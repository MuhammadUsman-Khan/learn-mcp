// The Worker's embedder: the AI binding, unless EMBEDDER says otherwise.
import { chooseEmbedder, MODEL } from "./embed";

export const workerEmbedder = (env: { AI: Ai; EMBEDDER?: string }) =>
  chooseEmbedder(env.EMBEDDER, (texts) => env.AI.run(MODEL, { text: texts }));
