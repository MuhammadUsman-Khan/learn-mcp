import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet a person",
      description:
        "Return a friendly greeting for a person by name. Use when the user asks to greet or welcome someone.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("Name of the person to greet"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in an IANA time zone. Use for any question about what time or date it is now. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA time zone, for example Asia/Karachi or Europe/London"),
      }),
      outputSchema: z.object({ timezone: z.string(), iso: z.string(), local: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone = "UTC" }) => {
      const now = new Date();
      let local: string;
      try {
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A tool error (not a thrown exception) lets the model correct itself.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${timezone}". Use an IANA name such as Asia/Karachi, or omit it for UTC.`,
            },
          ],
        };
      }
      const result = { timezone, iso: now.toISOString(), local };
      return {
        content: [{ type: "text", text: `${local} (${timezone})` }],
        structuredContent: result,
      };
    },
  );
}
