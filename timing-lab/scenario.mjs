export const speech = [[2, 3.3], [5.1, 6], [8.2, 10.1], [13, 14.3],
  [16.2, 19.3], [21.1, 21.8], [23.4, 25.8], [28.2, 29.6], [32, 34.7], [38, 40.5]];
export const shifted = seconds => speech.map(([start, end]) => [start + seconds, end + seconds]);
