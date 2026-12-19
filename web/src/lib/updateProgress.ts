/**
 * Où en est une mise à jour de NeoHome, pour la barre d'avancement de Réglages → Système.
 *
 * Le service de mise à jour écrit son état (phase, étape) ; au milieu, NeoHome redémarre et ne répond
 * plus pendant quelques secondes : ce silence est lui-même une étape. Ici, seulement la décision, sans
 * navigateur, pour pouvoir l'essayer (test/update.test.ts).
 */
export type UpdateStage = "fetch" | "install" | "restart" | "check";
export const UPDATE_STEPS = 4;

export interface UpdateProgress {
  step: number;
  steps: number;
  stage: UpdateStage;
}

const ORDER: UpdateStage[] = ["fetch", "install", "restart", "check"];

/**
 * @param phase     phase écrite par le service (« updating », « checking », « ok »…)
 * @param step      étape dans « updating » : « fetch » puis « install » (absente avec un ancien service)
 * @param reachable NeoHome a-t-il répondu à la dernière question ?
 * @param reached   étape la plus avancée déjà montrée : la barre ne recule jamais (un état relu juste
 *                  après le redémarrage peut encore dire « installation »)
 */
export function updateProgress(p: { phase: string | undefined; step?: string; reachable: boolean; reached?: number }): UpdateProgress | null {
  let stage: UpdateStage;
  if (!p.reachable) stage = "restart";
  else if (p.phase === "checking") stage = "check";
  else if (p.phase === "updating") stage = p.step === "install" ? "install" : "fetch";
  else return null;
  const step = Math.max(ORDER.indexOf(stage) + 1, p.reached ?? 0);
  return { step, steps: UPDATE_STEPS, stage: ORDER[step - 1]! };
}
