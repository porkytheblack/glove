/**
 * Whether a run's model is told it can look at images (Lether's `vision`):
 * `--vision on|off|auto`. In auto, an OpenRouter model takes images when its
 * entry in OpenRouter's public model list names `image` among its input
 * modalities; any other provider, or a list that could not be read, is off.
 */
export type VisionSetting = "on" | "off" | "auto";

/** What the trace reads of one model in OpenRouter's list. */
export interface OpenRouterModelInfo {
  id: string;
  top_provider?: { max_completion_tokens?: number | null };
  architecture?: { input_modalities?: string[] };
}

export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

export function parseVisionSetting(value: string | undefined): VisionSetting | undefined {
  const setting = value ?? "auto";
  return setting === "on" || setting === "off" || setting === "auto" ? setting : undefined;
}

/** The model's entry in OpenRouter's list; undefined when it is not listed; an Error when the list could not be read. */
export async function fetchOpenRouterModel(model: string, fetchImpl: typeof fetch = fetch): Promise<OpenRouterModelInfo | undefined | Error> {
  try {
    const response = await fetchImpl(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return new Error(`OpenRouter's model list answered ${response.status}`);
    const list = (await response.json()) as { data?: OpenRouterModelInfo[] };
    return list.data?.find((entry) => entry.id === model);
  } catch (cause) {
    return cause instanceof Error ? cause : new Error(String(cause));
  }
}

/** The vision decision, and a line for stderr saying why when it was not given outright. */
export function decideVision(setting: VisionSetting, provider: string, info: OpenRouterModelInfo | undefined | Error): { vision: boolean; note?: string } {
  if (setting !== "auto") return { vision: setting === "on" };
  if (provider !== "openrouter") return { vision: false, note: `--vision auto: no model metadata for provider ${provider}; vision off (give --vision on if the model takes images).` };
  if (info instanceof Error) return { vision: false, note: `--vision auto: could not read OpenRouter's model list (${info.message}); vision off.` };
  if (!info) return { vision: false, note: "--vision auto: the model is not in OpenRouter's model list; vision off." };
  const modalities = info.architecture?.input_modalities ?? [];
  const vision = modalities.includes("image");
  return { vision, note: `--vision auto: ${info.id} takes ${modalities.join(", ") || "no listed"} input; vision ${vision ? "on" : "off"}.` };
}
