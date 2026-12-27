import { describe, expect, test } from 'vitest';
import { fitCues, splitText } from './captions';

describe('splitText', () => {
  test('a short text stays whole', () => {
    expect(splitText('Hola a todos.', 84)).toEqual(['Hola a todos.']);
  });

  test('a long text is cut at the end of a sentence when there is one far enough in', () => {
    const text = 'Salimos de Chaves a las ocho de la mañana. La niebla tapaba todo el valle y apenas se veía el camino entre los pinos.';

    const pieces = splitText(text, 60);

    expect(pieces[0]).toBe('Salimos de Chaves a las ocho de la mañana.');
    expect(pieces.every((piece) => piece.length <= 60)).toBe(true);
    expect(pieces.join(' ')).toBe(text);
  });

  test('without sentences it cuts at a comma, and without commas between words', () => {
    expect(splitText('primero subimos por la pista ancha, luego bajamos por el sendero', 40))
      .toEqual(['primero subimos por la pista ancha,', 'luego bajamos por el sendero']);
    expect(splitText('uno dos tres cuatro cinco seis siete ocho', 20)).toEqual(['uno dos tres cuatro', 'cinco seis siete', 'ocho']);
  });

  test('a single word longer than the limit is kept in one piece', () => {
    expect(splitText('supercalifragilisticoespialidoso', 10)).toEqual(['supercalifragilisticoespialidoso']);
  });
});

describe('fitCues', () => {
  test('the pieces of a long segment share its time by their length', () => {
    const cues = fitCues([{ start: 10, end: 20, text: 'aaaa bbbb cccc dddd. eeee ffff gggg hhhh.' }], { maxChars: 20, maxSeconds: 7, charsPerSecond: 15 });

    expect(cues.map((cue) => cue.text)).toEqual(['aaaa bbbb cccc dddd.', 'eeee ffff gggg hhhh.']);
    expect(cues[0]).toMatchObject({ start: 10, end: 15 });
    expect(cues[1]).toMatchObject({ start: 15, end: 20 });
  });

  test('empty segments go away and the text is tidied', () => {
    expect(fitCues([{ start: 0, end: 1, text: '   ' }, { start: 1, end: 2, text: '  Hola   mundo ' }]))
      .toEqual([{ start: 1, end: 2, text: 'Hola mundo' }]);
  });

  test('a subtitle neither outstays its limit nor runs into the next one', () => {
    const cues = fitCues([{ start: 0, end: 30, text: 'Despacio.' }, { start: 3, end: 5, text: 'Rápido.' }]);

    expect(cues[0]).toEqual({ start: 0, end: 3, text: 'Despacio.' });
    expect(cues[1]).toEqual({ start: 3, end: 5, text: 'Rápido.' });
    expect(fitCues([{ start: 0, end: 30, text: 'Despacio.' }])[0].end).toBe(7);
  });

  test('a segment without a usable end gets one from a reading speed', () => {
    const [cue] = fitCues([{ start: 4, end: Number.NaN, text: 'x'.repeat(30) }]);

    expect(cue).toEqual({ start: 4, end: 6, text: 'x'.repeat(30) });
  });
});
