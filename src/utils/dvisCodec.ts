export type DvisBlock = {
  id: string;
  type: "markdown" | "python";
  source: string;
};

export type DvisDoc = {
  version: 1;
  blocks: DvisBlock[];
};

export function decodeDvis(text: string): DvisDoc {
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || !Array.isArray(data.blocks)) {
    throw new Error("Invalid dvis file");
  }
  return data as DvisDoc;
}

export function encodeDvis(doc: DvisDoc): string {
  return JSON.stringify(doc);
}

export function defaultDvisDoc(): DvisDoc {
  return {
    version: 1,
    blocks: [
      {
        id: `block-${Date.now()}`,
        type: "markdown",
        source: "# New DVIS Document",
      },
    ],
  };
}
