import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { mcpTools, registerMcpTool } from "./tools";

type McpAuthContext = {
  userId: string;
  scopes: string[] | null;
};

export const createMcpServer = ({ userId, scopes }: McpAuthContext) => {
  const server = new McpServer(
    {
      name: "guilders-mcp-server",
      version: "1.0.0",
    },
    {
      capabilities: {
        logging: {},
      },
    },
  );

  const grantedTools =
    scopes === null ? [] : mcpTools.filter((tool) => scopes.includes(tool.requiredScope));

  for (const tool of grantedTools) {
    registerMcpTool(server, tool, { userId });
  }

  return server;
};
