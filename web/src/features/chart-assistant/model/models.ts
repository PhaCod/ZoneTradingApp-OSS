export type AssistantModel = { id: string; name: string };
export type ModelList = {
  models: string[];
  catalog?: AssistantModel[];
  truncated?: boolean;
  nextCursor?: string;
};

export function modelName(id: string) {
  return id
    .replace(/^models\//, '')
    .replace(/[-_]/g, ' ')
    .replace(/\bgpt\b/gi, 'GPT')
    .replace(
      /\b(claude|gemini|sonnet|opus|haiku|flash|pro)\b/gi,
      (word) => word[0]!.toUpperCase() + word.slice(1),
    );
}

export function normalizeModels(result: ModelList): AssistantModel[] {
  const catalog = new Map(result.catalog?.map((model) => [model.id, model.name]));

  const available = new Set(result.models);
  const ordered = [...catalog.keys()].filter((id) => available.has(id));

  return [...new Set([...ordered, ...result.models])].slice(0, 500).map((id) => ({
    id,
    name: catalog.get(id) && catalog.get(id) !== id ? catalog.get(id)! : modelName(id),
  }));
}

function version(text: string, pattern: RegExp) {
  const match = pattern.exec(text);

  return match ? Number(match[1]!.replace(/-(\d)$/, '.$1').replace('-', '.')) || 0 : 0;
}

/**
 * Heuristic strength score for a listed model ID. Only ranks models the provider
 * actually returned; it never invents IDs. Larger tiers/newer versions rank first.
 */
export function modelStrength(provider: string, id: string) {
  const text = id.toLowerCase().replace(/^models\//, '');
  const penalty =
    (/(?:^|[-.])nano(?:$|[-.])/.test(text) ? 30 : 0) +
    (/(?:^|[-.])(?:mini|lite)(?:$|[-.])/.test(text) ? 15 : 0) +
    (/preview|exp(?:erimental)?|latest/.test(text) ? 1 : 0);
  if (provider === 'claude') {
    const tier = /opus/.test(text)
      ? 30
      : /sonnet/.test(text)
        ? 20
        : /haiku/.test(text)
          ? 5
          : 0;
    // claude-opus-4-1, claude-sonnet-4-5, claude-3-7-sonnet, claude-3-5-haiku.
    const v =
      version(text, /(?:opus|sonnet|haiku)-(\d{1,2}(?:-\d)?)(?:-|$)/) ||
      version(text, /claude-(\d{1,2}(?:-\d)?)-/);

    return v * 10 + tier - penalty;
  }
  if (provider === 'gemini') {
    const tier = /pro/.test(text)
      ? 20
      : /flash-lite/.test(text)
        ? 2
        : /flash/.test(text)
          ? 10
          : 0;

    return version(text, /gemini-(\d+(?:\.\d+)?)/) * 10 + tier - penalty;
  }
  // OpenAI: gpt-5 > gpt-4.1 > gpt-4o; o-series reasoning models are strong too.
  const gpt = version(text, /^gpt-(\d+(?:\.\d+)?)/);
  const reasoning = version(text, /^o(\d+)(?:$|-)/);
  const base = gpt ? gpt * 10 : reasoning ? 40 + reasoning * 2 : 0;

  return base + (/^gpt-\d+(?:\.\d+)?o/.test(text) ? -2 : 0) - penalty;
}

export function strongestModel(provider: string, models: readonly AssistantModel[]) {
  let best: AssistantModel | undefined;
  for (const model of models) {
    if (!best || modelStrength(provider, model.id) > modelStrength(provider, best.id)) {
      best = model;
    }
  }

  return best;
}
