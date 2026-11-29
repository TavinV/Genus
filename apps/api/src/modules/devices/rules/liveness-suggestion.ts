/**
 * Sugestão de limiar de vivacidade a partir dos pareceres do RH sobre as tentativas reprovadas
 * (docs/SPEC-tentativas-reprovadas.md §7). Função pura: só nota, limiar da hora e parecer.
 * A sugestão só baixa o limiar, pouco por vez, e nunca libera uma fraude confirmada.
 */
import { LIVENESS_RANGE } from './calibration-result';

/** [A CONFIRMAR] quanto o limiar pode baixar de uma vez. */
export const MAX_STEP = 0.05;
/** [A CONFIRMAR] alarmes falsos que precisam ficar liberados para haver sugestão. */
export const MIN_RELEASED = 5;
/** [A CONFIRMAR] folga acima da maior fraude confirmada. */
export const FRAUD_MARGIN = 0.01;
/**
 * A engine reprova imagem com cor de tela se `nota < 1,2 × limiar`
 * (services/face-engine/app/api/routes/recognize.py). Mudou lá, mude aqui.
 */
export const SCREEN_COLOR_FACTOR = 1.2;
/** As colunas são REAL: 0,82 pode voltar do banco como 0,81999999. */
const EPSILON = 0.000001;

export type Verdict = 'fraude_confirmada' | 'alarme_falso';

export interface AnalyzedAttempt {
  verdict: Verdict;
  score: number | null;
  /** Limiar em vigor na reprovação; null só nas fotos antigas. */
  threshold: number | null;
}

export type NoSuggestionReason = 'insufficient_cases' | 'limited_by_fraud' | 'at_minimum';

export interface LivenessSuggestion {
  currentThreshold: number;
  suggestedThreshold: number | null;
  reason: NoSuggestionReason | null;
  falseAlarms: { total: number; released: number };
  confirmedFrauds: { total: number; stillBlocked: number };
  /** Alarmes falsos de fotos antigas, sem o limiar da hora: ficam fora da conta. */
  ignoredWithoutThreshold: number;
}

const ceil2 = (v: number) => Math.ceil((v - EPSILON) * 100) / 100;
const floor2 = (v: number) => Math.floor((v + EPSILON) * 100) / 100;

/** `corte`: a foto só passaria com limiar até este valor. null = não dá para saber. */
export function releaseCeiling(a: AnalyzedAttempt): number | null {
  if (a.score === null) return null;
  // Sem o limiar da hora: na fraude vale o caso mais rígido; o alarme falso fica fora.
  if (a.threshold === null) return a.verdict === 'fraude_confirmada' ? a.score : null;
  // Abaixo do limiar reprovou o modelo; senão, a regra de cor de tela.
  return a.score < a.threshold - EPSILON ? a.score : a.score / SCREEN_COLOR_FACTOR;
}

const ceilings = (list: AnalyzedAttempt[]) => list.map(releaseCeiling).filter((c): c is number => c !== null);

export function suggestLivenessThreshold(attempts: AnalyzedAttempt[], currentThreshold: number): LivenessSuggestion {
  const alarms = attempts.filter((a) => a.verdict === 'alarme_falso');
  const frauds = attempts.filter((a) => a.verdict === 'fraude_confirmada');
  const alarmCeilings = ceilings(alarms);
  const fraudCeilings = ceilings(frauds);

  const stepFloor = Math.max(LIVENESS_RANGE.min, currentThreshold - MAX_STEP);
  const floor = ceil2(Math.max(stepFloor, ...fraudCeilings.map((c) => c + FRAUD_MARGIN)));
  /** Alarmes que um limiar a partir de `min` deixaria passar. */
  const releasableFrom = (min: number) => alarmCeilings.filter((c) => c < currentThreshold - EPSILON && floor2(c) >= min - EPSILON);

  const releasable = releasableFrom(floor);
  const suggested = releasable.length >= MIN_RELEASED ? Math.min(...releasable.map(floor2)) : null;

  let reason: NoSuggestionReason | null = null;
  if (suggested === null) {
    if (currentThreshold <= LIVENESS_RANGE.min + EPSILON) reason = 'at_minimum';
    else if (releasableFrom(ceil2(stepFloor)).length >= MIN_RELEASED) reason = 'limited_by_fraud';
    else reason = 'insufficient_cases';
  }

  const effective = suggested ?? currentThreshold;
  return {
    currentThreshold,
    suggestedThreshold: suggested,
    reason,
    falseAlarms: { total: alarms.length, released: suggested === null ? 0 : releasable.length },
    confirmedFrauds: { total: frauds.length, stillBlocked: fraudCeilings.filter((c) => c < effective - EPSILON).length },
    ignoredWithoutThreshold: alarms.filter((a) => a.threshold === null).length,
  };
}
