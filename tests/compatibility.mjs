import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {appendFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {createWorker, PSM} from 'tesseract.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const panelSelector = '[data-cue-lab-panel]';
const checks = ['read', 'write', 'visible', 'seek', 'undo'];
const ocrData = resolve(root, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int');
const localChrome = resolve(root, 'node_modules/.cue-chrome');
if (!process.env.PUPPETEER_CACHE_DIR && existsSync(localChrome)) {
  process.env.PUPPETEER_CACHE_DIR = localChrome;
}
const {default: puppeteer} = await import('puppeteer');
const {values: options} = parseArgs({options: {
  fixture: {type: 'boolean'},
  site: {type: 'string', multiple: true},
  'retry-browser-errors': {type: 'boolean'},
  'retry-inconclusive': {type: 'boolean'},
  out: {type: 'string', default: resolve(root, 'dist/compatibility')},
  headed: {type: 'boolean'}
}});
const status = (result, detail) => ({result, detail});
const blocked = detail => status('blocked', detail);
const unverified = detail => status('unverified', detail);
const pass = detail => status('pass', detail);
const fail = detail => status('fail', detail);

function parseChecklist(csv) {
  const lines = csv.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  const columns = line => Array.from(line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g),
    ([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain);
  assert.deepEqual(columns(lines.shift()).slice(0, 4), ['Order', 'Site', 'Group', 'FMHY primary URL']);
  const sites = lines.map(line => {
    const [order, site, , url] = columns(line);
    return {order: Number(order), site, url};
  });
  assert.equal(new Set(sites.map(site => site.site)).size, 25);
  assert.deepEqual(sites.map(site => site.order), Array.from({length: 25}, (_, index) => index + 1));
  return sites;
}

async function launch() {
  const browser = await puppeteer.launch({
    headless: !options.headed,
    enableExtensions: true,
    pipe: true,
    timeout: 20000,
    protocolTimeout: 15000,
    defaultViewport: {width: 1280, height: 800}
  });
  try {
    await browser.defaultBrowserContext().setDownloadBehavior({policy: 'deny'});
    const extension = await browser.installExtension(resolve(root, 'private-panel'));
    return {browser, extension};
  } catch (error) {
    await browser.close();
    throw error;
  }
}

async function mount(page, extension) {
  await extension.triggerAction(page);
  await page.waitForSelector(panelSelector, {visible: true, timeout: 6000});
}

function readPanel(page) {
  return page.$eval(panelSelector, host => {
    const panel = host.shadowRoot;
    const result = panel.querySelector('#status');
    return {
      videos: JSON.parse(panel.querySelector('#tracks').dataset.videos),
      revision: Number(result.dataset.revision || 0),
      result: result.dataset.result || null
    };
  });
}

async function action(page, selector) {
  const {revision} = await readPanel(page);
  const confirm = () => page.waitForFunction((host, before) =>
    Number(document.querySelector(host)?.shadowRoot.querySelector('#status').dataset.revision) > before,
  {timeout: 2500}, panelSelector, revision);
  try {
    await page.locator(panelSelector + ' >>> ' + selector).setTimeout(3500).click();
    await confirm();
  } catch {
    // A click can time out after it reaches the browser. Check before taking another action.
  }
  let after = await readPanel(page);
  if (after.revision === revision) {
    const button = await page.$(panelSelector + ' >>> ' + selector);
    try {
      if (button && await button.evaluate(el => !el.disabled &&
          el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}))) {
        await button.focus();
        if (await button.evaluate(el => el.getRootNode().activeElement === el) &&
            (await readPanel(page)).revision === revision) {
          await page.keyboard.press('Enter');
          await confirm().catch(() => {});
        }
      }
    } finally {
      await button?.dispose();
    }
    after = await readPanel(page);
  }
  return after.revision > revision ? after.result : 'button-unconfirmed';
}

function largestVideo(page, minimumDuration = 0) {
  return page.evaluateHandle(minimum => [...document.querySelectorAll('video')].filter(video => {
    const box = video.getBoundingClientRect();
    return box.width > 160 && box.height > 90 && video.checkVisibility() &&
      (!minimum || Number.isFinite(video.duration) && video.duration >= minimum);
  }).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] ?? null, minimumDuration);
}

async function getMedia(page, minimumDuration) {
  const handle = await largestVideo(page, minimumDuration);
  const video = handle.asElement();
  if (video) return video;
  await handle.dispose();
  return null;
}

function mediaState(video) {
  return video.evaluate(el => ({
    time: el.currentTime, duration: el.duration, paused: el.paused, ready: el.readyState,
    tracks: [...el.textTracks].filter(track => /^(subtitles|captions)$/.test(track.kind))
      .map(track => ({mode: track.mode, language: track.language, count: track.cues?.length ?? null}))
  }));
}

async function locateCue(video, baseline, after) {
  return video.evaluate((el, {original, afterTime}) => {
    const normalize = text => text.replace(/<[^>]*>/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
    const tracks = [...el.textTracks].filter(track => /^(subtitles|captions)$/.test(track.kind) &&
      track.mode !== 'disabled' && track.cues?.length);
    if (tracks.length !== 1) return null;
    const [track] = tracks;
    const cues = Array.from(track.cues, cue => ({
      start: cue.startTime, end: cue.endTime, line: normalize(cue.getCueAsHTML?.().textContent || cue.text || '')
    }));
    if (original) {
      const matches = cues.filter(cue => cue.line === original.line);
      return matches.length === 1 ? matches[0] : null;
    }
    return cues.find(cue => cue.start >= (afterTime ?? Math.max(8, el.currentTime + 1)) &&
      cue.start <= el.currentTime + 240 && cue.end < el.duration - 22 &&
      cue.end - cue.start >= 0.85 && cue.end - cue.start <= 4 &&
      cue.line.split(' ').length >= 3 && cue.line.length >= 18 && cue.line.length <= 86 &&
      cues.filter(candidate => candidate.line === cue.line).length === 1) ?? null;
  }, {original: baseline, afterTime: after});
}

async function move(video, time, play = false) {
  return video.evaluate(async (el, {time, play}) => {
    el.pause();
    if (Math.abs(el.currentTime - time) > 0.04 || el.seeking) {
      const settled = new Promise(resolve => {
        const finish = result => {
          clearTimeout(timer);
          el.removeEventListener('seeked', onSeek);
          resolve(result);
        };
        const onSeek = () => finish(true);
        const timer = setTimeout(() => finish(false), 4000);
        el.addEventListener('seeked', onSeek);
        el.currentTime = time;
      });
      if (!(await settled)) return false;
    }
    if (Math.abs(el.currentTime - time) > 0.45) return false;
    if (play) await Promise.race([el.play().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1800))]);
    else await new Promise(resolve => setTimeout(resolve, 180));
    return !play || !el.paused;
  }, {time, play});
}

async function presentFrame(video, time, playThrough) {
  if (!playThrough) return move(video, time);
  if (!(await move(video, time - 0.36, true))) return false;
  return video.evaluate(async (el, target) => {
    await new Promise(resolve => {
      const deadline = performance.now() + 3500;
      const inspect = () => {
        if (el.currentTime >= target || performance.now() >= deadline) resolve();
        else setTimeout(inspect, 25);
      };
      inspect();
    });
    el.pause();
    return Math.abs(el.currentTime - target) < 0.16;
  }, time);
}

let recognizer;
async function observe(page, video, cue, expectedStart, playThrough = false, narrowCrop = false) {
  const matches = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().includes(cue.line);
  const offsets = [-0.35, 0.35];
  const found = [];
  for (const offset of offsets) {
    if (!(await presentFrame(video, expectedStart + offset, playThrough))) return null;
    const visible = await video.evaluate((el, line) => {
      const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      const player = el.getBoundingClientRect();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!normalize(node.textContent).includes(line) &&
            (parent.textContent.length > 180 || !normalize(parent.textContent).includes(line))) continue;
        const box = parent.getBoundingClientRect();
        if (box.width > 0 && box.height > 0 && box.bottom >= player.top && box.top <= player.bottom &&
            box.left >= player.left - 2 && box.right <= player.right + 2 &&
            parent.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return true;
      }
      return false;
    }, cue.line);
    if (visible) {
      found.push(true);
      continue;
    }
    const box = await video.boundingBox();
    if (!box || box.width < 160 || box.height < 90) return null;
    const viewport = page.viewport();
    const x = Math.max(0, Math.floor(box.x + box.width * (narrowCrop ? 0.22 : 0)));
    const y = Math.max(0, Math.floor(box.y + box.height * (narrowCrop ? 0.89 : 0.50)));
    const width = Math.floor(Math.min(box.x + box.width * (narrowCrop ? 0.78 : 1), viewport.width) - x);
    const height = Math.floor(Math.min(box.y + box.height, viewport.height) - y);
    if (width < 160 || height < 45) return null;
    try {
      recognizer ??= createWorker('eng', 1, {langPath: ocrData, cacheMethod: 'none'});
      const png = await page.screenshot({clip: {x, y, width, height}, captureBeyondViewport: false});
      const worker = await recognizer;
      await worker.setParameters({tessedit_pageseg_mode: narrowCrop ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK});
      const {data} = await worker.recognize(Buffer.from(png));
      found.push(matches(data.text));
    } catch {
      return null;
    }
  }
  return !found[0] && found[1];
}

function timingMatches(cue, original, shift) {
  return cue && Math.abs(cue.start - original.start - shift) < 0.05 &&
    Math.abs(cue.end - original.end - shift) < 0.05;
}

function timingSample(video) {
  return video.evaluateHandle(el => {
    const tracks = Array.from(el.textTracks).filter(track =>
      /^(subtitles|captions)$/.test(track.kind) && track.mode !== 'disabled' && track.cues?.length);
    if (tracks.length !== 1) return null;
    const [track] = tracks;
    const cue = Array.from(track.cues).find(item => Number.isFinite(item.startTime) && Number.isFinite(item.endTime));
    return cue ? {track, cue, start: cue.startTime, end: cue.endTime} : null;
  });
}

function sampleMoved(sample, offset) {
  return sample.evaluate((item, delta) => {
    if (!item || !Array.from(item.track.cues || []).includes(item.cue)) return null;
    return Math.abs(item.cue.startTime - item.start - delta) < 0.05 &&
      Math.abs(item.cue.endTime - item.end - delta) < 0.05;
  }, offset);
}

function resumeVideo(video) {
  return video.evaluate(async el => {
    if (el.paused) await Promise.race([el.play().catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 1800))]);
    return !el.paused;
  });
}

async function measure(page, extension, video, report) {
  await video.evaluate(el => el.scrollIntoView({block: 'center', inline: 'nearest'}));
  await mount(page, extension);
  const initial = await readPanel(page);
  report.detail.refresh = await action(page, '#refresh');
  const panel = report.detail.refresh === 'refreshed' ? await readPanel(page) : initial;
  const {tracks} = await mediaState(video);
  const readable = tracks.filter(track => track.mode !== 'disabled' && track.count > 0);
  report.detail.tracks = tracks;
  report.detail.frame = 'main';
  const total = panel.videos.flatMap(item => item.tracks).reduce((sum, track) => sum + (track.count || 0), 0);
  report.read = total && readable.length
    ? pass(readable.map(track => track.mode + ' (' + track.count + ' cues)').join(', '))
    : fail('No readable subtitle cues on the selected main-frame video.');
  if (report.read.result !== 'pass') return;
  let cue = await locateCue(video);
  let playThrough = false;
  const narrowCrop = report.site === 'Cinefork';
  const observeCue = (candidate, start) => observe(page, video, candidate, start, playThrough, narrowCrop);
  let hasBaseline = cue && await observeCue(cue, cue.start);
  if (cue && !hasBaseline && report.site === 'Cinefork') {
    // Some players only update their overlay while playback advances.
    playThrough = true;
    for (let attempt = 0; attempt < 3 && !hasBaseline; attempt++) {
      hasBaseline = await observeCue(cue, cue.start);
      if (hasBaseline || attempt === 2) break;
      const next = await locateCue(video, null, cue.start + 1);
      if (!next) break;
      cue = next;
    }
  }
  report.detail.visualBaseline = Boolean(hasBaseline);
  if (!(cue ? await move(video, cue.start - 1, true) : await resumeVideo(video))) {
    report.write = blocked('Playback could not resume for the shift action.');
    return;
  }
  const sample = await timingSample(video);
  let shifted;
  try {
    shifted = await action(page, '[data-shift="5"]');
  } catch (error) {
    await sample.dispose();
    throw error;
  }
  report.detail.later = shifted;
  try {
    if (shifted !== 'shifted') {
      report.write = shifted === 'button-unconfirmed' ? unverified('Panel button outcome unconfirmed.')
        : fail('Panel returned ' + shifted + '.');
      return;
    }
    if (!cue) {
      const moved = await sampleMoved(sample, 5);
      report.write = moved === true ? pass('Panel accepted +5s and sampled cue timestamps moved +5s.')
        : moved === false ? fail('Panel accepted +5s but the sampled cue timestamps did not move +5s.')
          : unverified('Panel accepted the write. The sampled cue could not be validated independently.');
      return;
    }
    const written = timingMatches(await locateCue(video, cue), cue, 5);
    report.write = written ? pass('Panel accepted +5s and sampled cue timestamps moved +5s.')
      : fail('Panel accepted +5s, but the sampled cue did not retain the expected timestamps.');
    if (!written) return;
    const visible = hasBaseline && await observeCue(cue, cue.start + 5);
    report.visible = visible ? pass('The same visible line moved +5s within the 0.5s check window.')
      : hasBaseline && await observeCue(cue, cue.start)
        ? fail('The line still appeared at its baseline after +5s.')
        : unverified('No reliable visual comparison for the sampled line.');
    const away = await move(video, cue.start + 21);
    const returned = away && await move(video, cue.start + 5.35);
    if (returned) {
      const persisted = timingMatches(await locateCue(video, cue), cue, 5);
      report.seek = !persisted ? fail('Sampled timestamps changed after seeking away and back.')
        : visible && await observeCue(cue, cue.start + 5)
          ? pass('Shifted timing and visible appearance survived seeking.')
          : unverified('Timestamp shift survived seeking. Visible persistence remains unverified.');
    } else report.seek = blocked('Could not seek away and return to the sample.');
  } finally {
    try {
      if (shifted === 'shifted' || shifted === 'button-unconfirmed') {
        const result = await action(page, '[data-shift="0"]');
        report.detail.undoAction = result;
        const restored = cue ? timingMatches(await locateCue(video, cue), cue, 0) : await sampleMoved(sample, 0);
        report.undo = result === 'undone' && restored
          ? hasBaseline && await observeCue(cue, cue.start)
            ? pass('Sampled cue timestamps and visible appearance returned to baseline.')
            : unverified('Sampled timestamps restored. Visible restoration remains unverified.')
          : result === 'undone' || result === 'button-unconfirmed'
            ? unverified('Complete restoration could not be verified.')
            : fail('Panel returned ' + result + ' during Undo.');
      }
    } finally {
      await sample.dispose();
    }
  }
  if (shifted === 'shifted' && report.detail.undoAction === 'undone' && cue &&
      await move(video, cue.start - 1, true)) {
    report.detail.earlier = await action(page, '[data-shift="-5"]');
    report.detail.earlierTimestamp = timingMatches(await locateCue(video, cue), cue, -5) ? 'pass' : 'unverified';
    report.detail.earlierUndo = await action(page, '[data-shift="0"]');
  }
}

const pilotTitles = {
  FlyStream: ['/movie/1585?play=1&t=106'],
  Cinefork: ['/media/tmdb-movie-771-home-alone', '/media/tmdb-movie-438631-dune']
};
const baseHost = url => new URL(url).hostname.replace(/^www\./, '');
const safeTitle = title => title.replace(/[\r\n\t]/g, ' ').trim().slice(0, 160);

function freshReport(site) {
  return {...site, title: null, server: null, browser: null, detail: {},
    ...Object.fromEntries(checks.map(check => [check, unverified('Stage not reached.')]))};
}

function stopBeforeRead(report, reason) {
  report.read = blocked(reason);
}

function isRetryable(report) {
  return report.read.result === 'blocked' &&
    /^(?:Browser (?:could not complete|control timed out|disconnected)|The page changed|A playback or extension control disappeared)/
      .test(report.read.detail);
}

async function pageAccess(page, expected, response) {
  if (!/^https?:/.test(page.url())) return 'Browser interstitial or error page.';
  if (baseHost(page.url()) !== baseHost(expected)) return 'Navigation redirected away from the listed site.';
  const initial = await page.evaluate(() => document.title + '\n' + document.body?.innerText.slice(0, 1400));
  if (/making sure you.re not a bot/i.test(initial)) {
    // Allow a normal automatic page load. Never interact with the challenge.
    await page.waitForFunction(() => !/making sure you.re not a bot/i.test(document.title), {timeout: 10000})
      .catch(() => {});
  }
  const text = await page.evaluate(() => document.title + '\n' + document.body?.innerText.slice(0, 1400));
  if (!/^https?:/.test(page.url()) || baseHost(page.url()) !== baseHost(expected)) {
    return 'Navigation left the listed site.';
  }
  if (/making sure you.re not a bot|verify (that )?you are human|captcha|attention required|just a moment|access denied|request blocked/i.test(text)) {
    return 'Access challenge or access-denied page.';
  }
  if (response && response.status() >= 400 && !(response.status() === 403 && initial !== text)) {
    return 'HTTP ' + response.status() + ' from the listed site.';
  }
  if (/\/login\b|\/sign-?in\b/.test(new URL(page.url()).pathname) ||
      /not available in your (region|country|location)|this site (has been|is) seized|domain (is )?for sale|buy this domain/i.test(text)) {
    return 'Account, regional, or unavailable-site page.';
  }
  return null;
}

async function navigate(page, url, site) {
  const response = await page.goto(url, {waitUntil: 'domcontentloaded', timeout: 23000}).catch(error => {
    if (error.name === 'TimeoutError' && /^https?:/.test(page.url())) return null;
    throw error;
  });
  await delay(500);
  return pageAccess(page, site.url, response);
}

async function titleLinks(page, site) {
  return page.evaluate(host => {
    const links = Array.from(document.querySelectorAll('a[href]'), a => {
      const box = a.getBoundingClientRect();
      const url = new URL(a.href);
      return {href: url.href, path: url.pathname, host: url.hostname.replace(/^www\./, ''),
        visible: box.width > 0 && box.height > 0, label: a.getAttribute('aria-label') || a.innerText || ''};
    }).filter(link => link.host === host && /^https?:/.test(link.href) &&
      link.visible && /\/(?:movies?|film|watch|title|tv|series|show|anime|details|on-demand|vod|media)[/-].+/i.test(link.path) &&
      !/\/(?:browse|category|genre|collection|search|leaks|popular|trending|upcoming|top-rated)(?:\/|$)/i.test(link.path));
    return [...new Map(links.map(link => [link.path, link])).values()]
      .sort((a, b) => Number(/\/(movie|film)/i.test(b.path)) - Number(/\/(movie|film)/i.test(a.path)))
      .slice(0, 10);
  }, baseHost(site.url));
}

async function clickControl(page, pattern) {
  const element = await page.evaluateHandle(({source, flags}) => {
    const re = new RegExp(source, flags);
    return Array.from(document.querySelectorAll('button, a[href], [role="button"], [role="menuitem"], [role="option"], [role="switch"]'))
      .find(item => {
        const box = item.getBoundingClientRect();
        if (item.tagName === 'A' && new URL(item.href).hostname !== location.hostname) return false;
        return box.width > 0 && box.height > 0 && !item.disabled &&
          item.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}) &&
          [item.getAttribute('aria-label'), item.innerText, item.title]
            .some(label => label && re.test(label.replace(/\s+/g, ' ').trim()));
      }) ?? null;
  }, {source: pattern.source, flags: pattern.flags});
  try {
    const button = element.asElement();
    if (!button) return false;
    return await button.click().then(() => true, () => false);
  } finally {
    await element.dispose();
  }
}

async function dismissPlayerPopup(page) {
  const close = /^(?:close (?:ad(?:vertisement)?|popup|welcome(?: dialog)?)|dismiss (?:ad(?:vertisement)?|popup))$/i;
  if (await clickControl(page, close)) return true;
  // A plainly labelled Close inside a welcome or advertisement overlay is also safe to use.
  const popupClose = await page.evaluateHandle(() => {
    const shapes = '[role="dialog"],dialog,[aria-modal="true"],[aria-label*="advertisement" i],[aria-label*="welcome" i]';
    return [...document.querySelectorAll(shapes)].filter(dialog =>
      /welcome|advertisement/i.test((dialog.getAttribute('aria-label') || '') + ' ' +
        (dialog.querySelector('h1,h2,h3')?.textContent || '')))
      .flatMap(dialog => [...dialog.querySelectorAll('button,[role="button"]')])
      .find(button => button.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}) &&
        /^(?:close|dismiss|×|✕)$/i.test((button.getAttribute('aria-label') || button.innerText || button.title).trim())) ?? null;
  });
  try {
    if (popupClose.asElement()) return await popupClose.asElement().click().then(() => true, () => false);
  } finally {
    await popupClose.dispose();
  }
  for (const frame of page.mainFrame().childFrames()) {
    if (await clickControl(frame, close).catch(() => false)) return true;
  }
  return false;
}

async function waitForPlayerControl(page, pattern, timeout = 4500) {
  const expires = Date.now() + timeout;
  while (Date.now() < expires) {
    if (await clickControl(page, pattern)) return true;
    await dismissPlayerPopup(page);
    await delay(275);
  }
  return false;
}

async function activateFocusedControl(page, pattern) {
  for (let attempt = 0; attempt < 14; attempt++) {
    const focused = await page.evaluate(({source, flags}) => {
      const element = document.activeElement;
      if (!element?.matches('button,[role="button"],[role="menuitem"],[role="option"]') ||
          !element.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return false;
      const re = new RegExp(source, flags);
      return [element.getAttribute('aria-label'), element.innerText, element.title]
        .some(label => label && re.test(label.replace(/\s+/g, ' ').trim()));
    }, {source: pattern.source, flags: pattern.flags});
    if (focused) {
      await page.keyboard.press('Enter');
      return true;
    }
    await page.keyboard.press('Tab');
  }
  return false;
}

async function setCineforkCaptions(page, video, report) {
  const box = await video.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const visibleClick = selector => page.locator(selector).setTimeout(4500).click()
    .then(() => true, () => false);
  // Cinefork's gear and back arrow currently have no accessible name.
  report.detail.settingsOpened = await visibleClick('button:has(svg[viewBox="0 0 48.4 48.4"])');
  if (!report.detail.settingsOpened) return;
  await delay(400);
  report.server = await page.evaluate(() => [...document.querySelectorAll('button')]
    .map(button => button.innerText.trim()).find(text => /^Source\s+\S/i.test(text))
    ?.replace(/^Source\s+/i, '').replace(/\s+/g, ' ').slice(0, 50) ?? null);
  report.detail.subtitlesOpened = await waitForPlayerControl(page, /^Subtitles\s+Off$/i);
  if (!report.detail.subtitlesOpened) return;
  await delay(500);
  report.detail.customizeOpened = await waitForPlayerControl(page, /^Customize$/i);
  if (!report.detail.customizeOpened) return;
  await page.waitForFunction(() => [...document.querySelectorAll('p')].some(label =>
    label.textContent.trim() === 'Native video subtitles' && label.checkVisibility()), {timeout: 4500});
  const row = await page.evaluateHandle(() => [...document.querySelectorAll('p')]
    .find(label => label.textContent.trim() === 'Native video subtitles')?.parentElement.querySelector('button') ?? null);
  try {
    const toggle = row.asElement();
    if (!toggle) return;
    const off = button => button.classList.contains('bg-buttons-toggleDisabled');
    if (await toggle.evaluate(off)) {
      await toggle.click();
      await delay(350);
    }
    report.detail.nativeEnabled = await toggle.evaluate(button => button.classList.contains('bg-buttons-toggle'));
  } finally {
    await row.dispose();
  }
  if (!report.detail.nativeEnabled) return;
  report.detail.returnedToLanguages = await visibleClick('button:has(svg.feather-arrow-left)');
  if (!report.detail.returnedToLanguages) return;
  await delay(450);
  report.detail.captionSelected = await waitForPlayerControl(page, /^Auto select$/i);
  if (report.detail.captionSelected) {
    await delay(500);
    report.detail.captionMenuClosed = await visibleClick('button:has(svg[viewBox="0 0 48.4 48.4"])');
    await page.mouse.move(5, 395);
  }
}

async function setCaptions(page, video, site, report) {
  const enough = state => state.tracks.some(track => track.mode !== 'disabled' && track.count);
  if (enough(await mediaState(video))) return;
  if (site.site === 'Cinefork') {
    await setCineforkCaptions(page, video, report);
    for (let attempt = 0; attempt < 12 && !enough(await mediaState(video)); attempt++) await delay(600);
    return;
  }
  if (site.site === 'FlyStream') {
    report.detail.popupClosed = await dismissPlayerPopup(page);
    const box = await video.boundingBox();
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    report.detail.settingsOpened = await waitForPlayerControl(page, /^Settings$/i);
    if (report.detail.settingsOpened) await delay(400);
    const label = await page.evaluate(() => [...document.querySelectorAll('button,[role="menuitem"]')]
      .map(button => (button.getAttribute('aria-label') || button.innerText || '').trim())
      .find(text => /^Server\s+(?:Direct HLS|HLS|Direct)$/i.test(text)));
    if (label) report.server = label.replace(/^Server\s+/i, '');
  } else {
    await clickControl(page, /^(?:player )?settings$/i);
    if (['Cinefork', 'FMFAU', 'Sleepy', 'Basement'].includes(site.site)) {
      await clickControl(page, /^Native subtitles\b/i);
    }
  }
  const subtitleControl = /^(?:CC|subtitles|captions|closed captions)(?:\s+(?:off|none|disabled|settings))?$/i;
  report.detail.subtitlesOpened = await waitForPlayerControl(page, subtitleControl);
  if (!report.detail.subtitlesOpened && site.site === 'FlyStream' && report.detail.settingsOpened) {
    report.detail.subtitlesOpened = await activateFocusedControl(page, subtitleControl);
  }
  if (site.site === 'FlyStream') {
    if (report.detail.subtitlesOpened) await delay(450);
    const alreadyExpanded = await page.evaluate(() => [...document.querySelectorAll('[aria-expanded="true"]')]
      .some(el => /^English\s+\d+/.test(el.textContent.trim())));
    if (!alreadyExpanded) await waitForPlayerControl(page, /^English\s*\d*$/i, 3000);
    const matchingTrack = /^(?:BluRay|WEB-DL)[\s\S]*Synced to your copy/i;
    report.detail.captionSelected = await waitForPlayerControl(page, matchingTrack, 9000) ||
      (report.detail.subtitlesOpened && await activateFocusedControl(page, matchingTrack));
  } else {
    await clickControl(page, /^English(?:\s*\([^)]+\)|\s*CC|\s*\d+)?$/i);
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    if (enough(await mediaState(video))) break;
    await delay(750);
  }
  await page.keyboard.press('Escape').catch(() => {});
}

async function startPlayer(page, site) {
  const playControl = /^(?:play|watch now|watch free|watch movie|start watching|resume playback)$/i;
  const pilot = ['FlyStream', 'Cinefork'].includes(site.site);
  const minimum = pilot ? 1200 : 0;
  let video = await getMedia(page, minimum);
  if (!video || (await mediaState(video)).ready < 2) {
    if (site.site !== 'FlyStream') await clickControl(page, playControl);
  }
  for (let attempt = 0; attempt < (pilot ? 38 : 8); attempt++) {
    await video?.dispose();
    if (attempt === 2 && site.site !== 'FlyStream') {
      await clickControl(page, playControl);
    }
    video = await getMedia(page, minimum);
    if (video) {
      const state = await mediaState(video);
      if (state.ready >= 2) {
        if (state.paused) await resumeVideo(video);
        await delay(500);
        const after = await mediaState(video);
        if (!after.paused && after.time - state.time >= 0.1) return video;
      }
    }
    await delay(650);
  }
  await video?.dispose();
  return null;
}

async function runSite(browser, extension, site) {
  const report = freshReport(site);
  report.browser = await browser.version();
  const page = await browser.newPage();
  page.setDefaultTimeout(4500);
  // Keep unexpected pop-ups out of the test and never use them as playback sources.
  page.on('popup', popup => void popup.close().catch(() => {}));
  let countdown;
  const deadline = new Promise(resolve => {
    countdown = setTimeout(() => {
      void page.close().catch(() => {});
      resolve('Site deadline reached.');
    }, 360000);
  });
  const run = async () => {
    const access = await navigate(page, site.url, site);
    if (access) return access;
    const discovered = await titleLinks(page, site);
    const preferred = (pilotTitles[site.site] || []).map(path => new URL(path, site.url).href);
    const links = [...new Set([...preferred, ...discovered.map(link => link.href)])]
      .filter(url => preferred.includes(url) ||
        !preferred.some(title => new URL(url).pathname === new URL(title).pathname))
      .slice(0, 2);
    if (!links.length) links.push(page.url());
    report.detail.attempts = [];
    for (const candidate of links) {
      if (candidate !== page.url()) {
        const barrier = await navigate(page, candidate, site);
        if (barrier && !/^HTTP (404|410)\b/.test(barrier)) return barrier;
        if (barrier) {
          report.detail.attempts.push(barrier);
          continue;
        }
      }
      if (['FlyStream', 'Cinefork'].includes(site.site)) await dismissPlayerPopup(page);
      const video = await startPlayer(page, site);
      if (baseHost(page.url()) !== baseHost(site.url)) {
        await video?.dispose();
        return 'Playback navigation redirected away from the listed site.';
      }
      report.title = safeTitle(await page.title()) || null;
      if (!video) {
        const embedded = await page.evaluate(() => [...document.querySelectorAll('iframe')]
          .some(frame => frame.clientWidth > 300 && frame.clientHeight > 150 && frame.src));
        report.detail.attempts.push(embedded ? 'Embedded player only. Main-frame writes are out of scope.'
          : 'No playable main-frame video found for this title.');
        continue;
      }
      try {
        const playback = await mediaState(video);
        report.detail.playback = {position: Math.round(playback.time), duration: Math.round(playback.duration)};
        await setCaptions(page, video, site, report);
        await measure(page, extension, video, report);
      } finally {
        await video.dispose();
      }
      report.detail.attempts.push(report.read.detail);
      if (report.read.result === 'pass' || report.write.result !== 'unverified') return null;
    }
    return report.read.result === 'fail' ? null : report.detail.attempts.at(-1) || 'No public playback entry found.';
  };
  try {
    const reason = await Promise.race([run(), deadline]);
    if (reason && report.read.result === 'unverified') stopBeforeRead(report, reason);
    else if (reason) report.detail.blocker = reason;
  } catch (error) {
    if (!browser.connected) throw error;
    const message = String(error.message);
    const code = message.match(/net::(ERR_[A-Z_]+)/)?.[1];
    let reason = 'Browser could not complete the playback or extension action.';
    if (code) reason = 'Browser network error ' + code + '.';
    else if (error.name === 'TimeoutError') reason = 'Browser control timed out.';
    else if (/context was destroyed|frame was detached|detached Frame/i.test(message)) {
      reason = 'The page changed while browser controls were being inspected.';
    } else if (/not clickable|not an element|no node found/i.test(message)) {
      reason = 'A playback or extension control disappeared before it could be used.';
    }
    if (report.read.result === 'unverified') stopBeforeRead(report, reason);
    else report.detail.blocker = reason;
  } finally {
    clearTimeout(countdown);
    await page.close().catch(() => {});
  }
  return report;
}

async function fixture(browser, extension) {
  const movie = await readFile(resolve(root, 'tests/fixtures/seekable.webm'));
  const server = createServer((request, response) => {
    if (request.url === '/seekable.webm') {
      const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
      const start = match ? Number(match[1]) : 0;
      const end = match?.[2] ? Math.min(movie.length - 1, Number(match[2])) : movie.length - 1;
      if (start > end) {
        response.writeHead(416, {'Content-Range': 'bytes */' + movie.length}).end();
        return;
      }
      const headers = {'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1};
      if (match) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + movie.length;
      response.writeHead(match ? 206 : 200, headers).end(movie.subarray(start, end + 1));
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><title>Cue Lab fixture</title><video width="640" height="360" muted></video>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage();
  try {
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.evaluate(async () => {
      const video = document.querySelector('video');
      const canvas = Object.assign(document.createElement('canvas'), {width: 360, height: 220});
      canvas.getContext('2d').fillRect(0, 0, 360, 220);
      video.srcObject = canvas.captureStream(15);
      const track = video.addTextTrack('subtitles', 'Fixture', 'en');
      track.mode = 'hidden';
      for (const [start, end] of [[1, 2], [3, 8], [10, 12], [20, 23]]) {
        track.addCue(new VTTCue(start, end, 'Synthetic test line'));
      }
      await video.play();
    });
    const starts = () => page.$eval('video', video => Array.from(video.textTracks[0].cues, cue => cue.startTime));
    await mount(page, extension);
    await mount(page, extension);
    assert.equal((await page.$$(panelSelector)).length, 1);
    assert.equal(await action(page, '#refresh'), 'refreshed');
    assert.deepEqual((await readPanel(page)).videos[0].tracks, [{mode: 'hidden', count: 4}]);
    assert.equal(await action(page, '[data-shift="5"]'), 'shifted');
    assert.deepEqual(await starts(), [6, 8, 15, 25]);
    await page.evaluate(() => {
      const overlay = document.createElement('div');
      overlay.id = 'fixture-obstruction';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
      document.documentElement.append(overlay);
    });
    const revision = (await readPanel(page)).revision;
    assert.equal(await action(page, '[data-shift="5"]'), 'shifted');
    assert.equal((await readPanel(page)).revision, revision + 1);
    await page.$eval('#fixture-obstruction', overlay => overlay.remove());
    assert.deepEqual(await starts(), [6, 8, 15, 25]);
    assert.equal(await action(page, '[data-shift="-5"]'), 'shifted');
    assert.deepEqual(await starts(), [-4, 0, 5, 15]);
    assert.equal(await action(page, '[data-shift="0"]'), 'undone');
    assert.deepEqual(await starts(), [1, 3, 10, 20]);
    await page.$eval('video', video => { video.addTextTrack('subtitles').mode = 'showing'; });
    assert.equal(await action(page, '[data-shift="5"]'), 'refused');
    await page.$eval('video', video => video.textTracks[1].addCue(new VTTCue(10, 12, 'Second track')));
    assert.equal(await action(page, '[data-shift="5"]'), 'refused');
    await page.$eval('video', video => { video.textTracks[1].mode = 'disabled'; });
    assert.equal(await action(page, '[data-shift="5"]'), 'shifted');
    await page.$eval('video', video => {
      const track = video.textTracks[0];
      track.removeCue(track.cues[3]);
      track.addCue(new VTTCue(26, 29, 'Player replacement'));
    });
    assert.equal(await action(page, '[data-shift="5"]'), 'invalidated');
    assert.equal(await action(page, '[data-shift="0"]'), 'undo-partial');
    assert.deepEqual(await starts(), [1, 3, 10, 26]);
    assert.equal(await action(page, '[data-shift="0"]'), 'undo-unavailable');
    assert.equal(await action(page, '[data-shift="5"]'), 'shifted');
    await page.$eval('video', video => { video.textTracks[0].cues[0].startTime += 1; });
    await page.locator(panelSelector + ' >>> #close').click();
    assert.equal((await page.$$(panelSelector)).length, 0);
    assert.deepEqual(await starts(), [3, 7, 10, 26]);
    console.log('Fixture passed: real toolbar action, single mount, Refresh, both offsets, repeated offset, read ambiguity, safe Undo, invalidation and Close.');
    await page.reload();
    await page.$eval('video', async video => {
      video.src = '/seekable.webm';
      const captions = video.addTextTrack('captions', 'Fixture', 'en');
      captions.mode = 'showing';
      captions.addCue(new VTTCue(10, 13, 'The green train leaves tonight'));
      await video.play();
    });
    const video = await getMedia(page);
    assert(video);
    try {
      const visual = freshReport({order: 0, site: 'Fixture'});
      await measure(page, extension, video, visual);
      for (const check of checks) assert.equal(visual[check].result, 'pass', check + ': ' + visual[check].detail);
      assert.equal(visual.detail.earlierTimestamp, 'pass');
      assert.equal(visual.detail.earlierUndo, 'undone');
      console.log('Seekable fixture passed: independently measured timestamps, visible subtitles, seek persistence and visible Undo.');
      await video.evaluate(el => { el.textTracks[0].cues[0].text = 'Hi'; });
      const shortCue = freshReport({order: 0, site: 'Fixture'});
      await measure(page, extension, video, shortCue);
      assert.equal(shortCue.write.result, 'pass');
      assert.equal(shortCue.detail.undoAction, 'undone');
      assert.equal(shortCue.visible.result, 'unverified');
      console.log('Short-cue fixture passed: timestamp writes verified without claiming a visible result.');
    } finally {
      await video.dispose();
    }
  } finally {
    await page.close().catch(() => {});
    server.close();
  }
}

async function publish(out, reports) {
  const escape = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  const columns = ['Order', 'Site', 'Title', 'Server', 'Track mode', 'Read', 'Write', 'Visible shift', 'Survives seek', 'Undo', 'Details'];
  const values = report => [
    report.order, report.site, report.title, report.server, report.detail.tracks?.map(track => track.mode).join(', '),
    ...checks.map(check => report[check].result),
    checks.map(check => check + ' — ' + report[check].detail).concat(report.detail.blocker || []).join(' | ')
  ];
  const csv = [columns, ...reports.map(values)].map(row => row.map(escape).join(',')).join('\n') + '\n';
  const md = ['# Cue Lab compatibility report', '', 'Sites recorded: ' + reports.length, '',
    '| # | Site | Read | Write | Visible shift | Seek | Undo |',
    '|---|---|---|---|---|---|---|',
    ...reports.map(r => '| ' + [r.order, r.site, ...checks.map(check => r[check].result)].join(' | ') + ' |'),
    '', ...reports.flatMap(r => [
      '## ' + r.order + '. ' + r.site, '',
      ...(r.title ? ['Page title — ' + r.title, ''] : []),
      ...(r.detail.playback ? ['Playback clock advanced at ' + r.detail.playback.position +
        's of ' + r.detail.playback.duration + 's.', ''] : []),
      ...checks.map(check => '- **' + check + '** — ' + r[check].result + '. ' + r[check].detail),
      ...(typeof r.detail.subtitlesOpened === 'boolean' ? ['- **Subtitle menu** — ' +
        (r.detail.subtitlesOpened ? 'opened.' : 'could not open.')] : []),
      ...(typeof r.detail.nativeEnabled === 'boolean' ? ['- **Native subtitles** — ' +
        (r.detail.nativeEnabled ? 'enabled.' : 'could not enable.')] : []),
      ...(typeof r.detail.captionSelected === 'boolean' ? ['- **Caption selection** — ' +
        (r.detail.captionSelected ? 'clicked the matching track.' : 'matching track was not selected.')] : []),
      ...(r.detail.refresh ? ['- **Refresh tracks** — ' + r.detail.refresh] : []),
      ...(r.detail.earlier ? ['- **5s earlier** — ' + r.detail.earlier +
        '. Timestamp check: ' + r.detail.earlierTimestamp + '. Undo: ' + r.detail.earlierUndo + '.'] : []),
      ...(r.detail.blocker ? ['- **Blocker** — ' + r.detail.blocker] : []),
      ...(r.detail.priorBrowserError ? ['- **Prior attempt** — ' + r.detail.priorBrowserError] : []),
      ...(r.detail.attempts ? ['- **Attempts** — ' + r.detail.attempts.join(' ')] : []), ''
    ])].join('\n');
  await Promise.all([writeFile(resolve(out, 'report.csv'), csv), writeFile(resolve(out, 'report.md'), md)]);
}

async function main() {
  const out = resolve(options.out);
  const sites = parseChecklist(await readFile(resolve(root, 'docs/compatibility-checklist.csv'), 'utf8'));
  const requested = sites.filter(site => !options.site || options.site.some(value =>
    value.toLowerCase() === site.site.toLowerCase() || value === String(site.order)));
  assert(requested.length, 'No matching sites in the checklist.');
  assert(!options['retry-inconclusive'] || options.site?.length, 'Select a site when retrying an inconclusive result.');
  const journal = resolve(out, 'results.jsonl');
  const history = options.fixture ? [] : (await readFile(journal, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  })).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const latest = new Map(history.map(report => [report.order, report]));
  const reports = () => [...latest.values()].sort((a, b) => a.order - b.order);
  let session = await launch();
  try {
    await fixture(session.browser, session.extension);
    if (options.fixture) return;
    await mkdir(dirname(journal), {recursive: true});
    await publish(out, reports());
    for (const site of requested) {
      const previous = latest.get(site.order);
      const retryBrowser = previous && options['retry-browser-errors'] && isRetryable(previous) &&
        !previous.detail.priorBrowserError;
      const retryPilot = previous && options['retry-inconclusive'] && previous.read.result !== 'blocked' &&
        checks.some(check => previous[check].result === 'unverified');
      if (previous && !retryBrowser && !retryPilot) {
        continue;
      }
      let report;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          report = await runSite(session.browser, session.extension, site);
          break;
        } catch (error) {
          if (session.browser.connected) throw error;
          await session.browser.close().catch(() => {});
          session = await launch();
        }
      }
      if (!report) {
        report = freshReport(site);
        stopBeforeRead(report, 'Browser disconnected on both attempts.');
      }
      if (retryBrowser) report.detail.priorBrowserError = previous.read.detail;
      if (retryPilot) report.detail.priorPilotResult = Object.fromEntries(checks.map(check => [check, previous[check].result]));
      await appendFile(journal, JSON.stringify(report) + '\n');
      latest.set(report.order, report);
      await publish(out, reports());
      console.log([report.order + '. ' + report.site,
        ...checks.map(check => check + '=' + report[check].result), report.read.detail].join(' | '));
    }
  } finally {
    await session.browser.close().catch(() => {});
    if (recognizer) await recognizer.then(worker => worker.terminate()).catch(() => {});
  }
}

export {action, dismissPlayerPopup, locateCue, move, navigate, observe, setCaptions, startPlayer, timingMatches};

export async function closeCaptionRecognizer() {
  if (!recognizer) return;
  await recognizer.then(worker => worker.terminate()).catch(() => {});
  recognizer = undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
