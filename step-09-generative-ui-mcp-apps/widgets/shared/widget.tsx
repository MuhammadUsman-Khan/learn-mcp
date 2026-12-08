// What every screen does: connect to the host with the standard MCP Apps API,
// keep the tool's input and result, and show loading, error and cancelled states.
import type { CallToolResult } from "@modelcontextprotocol/client";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { z } from "zod";
import "./styles.css";

export type Screen<T> = { app: App; data: T; args: Record<string, unknown> };
type Props<T> = { name: string; schema: z.ZodType<T>; view: (screen: Screen<T>) => ReactNode };

export const textOf = (result: CallToolResult) =>
  result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n").trim();

function Widget<T>({ name, schema, view: View }: Props<T>): ReactNode {
  const [args, setArgs] = useState<Record<string, unknown>>({});
  const [result, setResult] = useState<CallToolResult>();
  const [cancelled, setCancelled] = useState(false);
  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Before connecting, so the first notifications are not missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setArgs(params.arguments ?? {});
      created.ontoolresult = (params) => setResult(params);
      created.ontoolcancelled = () => setCancelled(true);
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return <p className="error">This screen could not connect. The answer is in the chat.</p>;
  if (cancelled) return <p className="muted">The request was cancelled.</p>;
  if (!app || !result) return <p className="muted">Loading…</p>;
  if (result.isError) return <p className="error">{textOf(result)}</p>;
  const parsed = schema.safeParse(result.structuredContent);
  if (!parsed.success) return <p className="error">This screen cannot show that result. The answer is in the chat.</p>;
  return <View app={app} data={parsed.data} args={args} />;
}

export function mount<T>(props: Props<T>): void {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Widget {...props} />
    </StrictMode>,
  );
}
