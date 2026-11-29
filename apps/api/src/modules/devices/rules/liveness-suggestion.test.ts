import { describe, expect, it } from 'vitest';
import { releaseCeiling, suggestLivenessThreshold, type AnalyzedAttempt } from './liveness-suggestion';

const alarm = (score: number, threshold: number | null = 0.85): AnalyzedAttempt => ({ verdict: 'alarme_falso', score, threshold });
const fraud = (score: number, threshold: number | null = 0.85): AnalyzedAttempt => ({ verdict: 'fraude_confirmada', score, threshold });
const FIVE = [0.8, 0.81, 0.82, 0.83, 0.84].map((s) => alarm(s));
/** Como o valor volta de uma coluna REAL. */
const real = (v: number) => Math.fround(v);

describe('corte: até que limiar a foto passaria', () => {
  it.each<[string, AnalyzedAttempt, number | null]>([
    ['modelo (nota abaixo do limiar)', alarm(0.8), 0.8],
    ['cor de tela (nota no limiar)', alarm(0.85), 0.85 / 1.2],
    ['cor de tela (nota acima)', fraud(0.96), 0.8],
    ['fraude antiga usa a própria nota', fraud(0.7, null), 0.7],
    ['alarme antigo fica fora', alarm(0.7, null), null],
    ['sem nota fica fora', { verdict: 'fraude_confirmada', score: null, threshold: 0.85 }, null],
  ])('%s', (_nome, attempt, expected) => {
    const got = releaseCeiling(attempt);
    if (expected === null) expect(got).toBeNull();
    else expect(got).toBeCloseTo(expected, 6);
  });
});

describe('sugestão de limiar de vivacidade', () => {
  it('exemplo da spec: cinco alarmes entre 0,80 e 0,84, fraudes em 0,40 e 0,62 → 0,80', () => {
    expect(suggestLivenessThreshold([...FIVE, fraud(0.4), fraud(0.62)], 0.85)).toEqual({
      currentThreshold: 0.85,
      suggestedThreshold: 0.8,
      reason: null,
      falseAlarms: { total: 5, released: 5 },
      confirmedFrauds: { total: 2, stillBlocked: 2 },
      ignoredWithoutThreshold: 0,
    });
  });

  it.each<[string, AnalyzedAttempt[], number, number | null, string | null]>([
    ['valores vindos de colunas REAL arredondam certo', [0.82, 0.82, 0.83, 0.83, 0.84].map((s) => alarm(real(s), real(0.85))), real(0.85), 0.82, null],
    ['corte com três casas arredonda para baixo', [0.829, 0.83, 0.831, 0.84, 0.845].map((s) => alarm(s)), 0.85, 0.82, null],
    ['baixa no máximo 0,05: o que está abaixo não conta', [...[0.6, 0.61, 0.62, 0.63].map((s) => alarm(s)), ...FIVE], 0.85, 0.8, null],
    ['quatro casos não bastam', FIVE.slice(1), 0.85, null, 'insufficient_cases'],
    ['sem nenhum parecer', [], 0.85, null, 'insufficient_cases'],
    ['fraude acima dos alarmes trava', [...FIVE, fraud(0.845)], 0.85, null, 'limited_by_fraud'],
    ['fraude no meio: sobem o piso e sobram menos de cinco', [...FIVE, fraud(0.81)], 0.85, null, 'limited_by_fraud'],
    ['fraude no meio com casos de sobra: piso logo acima dela', [...FIVE, ...FIVE.slice(2), alarm(0.82), alarm(0.82), fraud(0.81)], 0.85, 0.82, null],
    ['fraude antiga de nota alta trava', [...FIVE, fraud(0.9, null)], 0.85, null, 'limited_by_fraud'],
    ['já no mínimo', [0.5, 0.5, 0.5, 0.5, 0.5].map((s) => alarm(s, 0.5)), 0.5, null, 'at_minimum'],
    ['não passa abaixo de 0,50', [0.48, 0.49, 0.5, 0.505, 0.51, 0.515].map((s) => alarm(s, 0.52)), 0.52, null, 'insufficient_cases'],
    ['reprovados pela cor da tela liberam pelo corte nota/1,2', [0.96, 0.97, 0.98, 0.99, 1].map((s) => alarm(s)), 0.85, 0.8, null],
  ])('%s', (_nome, attempts, current, suggested, reason) => {
    const r = suggestLivenessThreshold(attempts, current);
    expect(r.suggestedThreshold).toBe(suggested);
    expect(r.reason).toBe(reason);
    if (suggested !== null) expect(r.suggestedThreshold!).toBeLessThan(current);
  });

  it('alarmes antigos são contados à parte', () => {
    const r = suggestLivenessThreshold([...FIVE, alarm(0.8, null), alarm(0.81, null)], 0.85);
    expect(r.ignoredWithoutThreshold).toBe(2);
    expect(r.falseAlarms).toEqual({ total: 7, released: 5 });
  });

  it('sem sugestão, conta as fraudes que o limiar atual bloqueia', () => {
    const r = suggestLivenessThreshold([fraud(0.4), fraud(0.9, null)], 0.85);
    expect(r.confirmedFrauds).toEqual({ total: 2, stillBlocked: 1 });
  });
});
