import { useState } from "react";
import { api } from "./api";
import { Dialog } from "./Dialog";

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState("");
  const [status, setStatus] = useState("");
  const url = `${location.origin}/mcp`;
  const config = JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token || "YOUR_TOKEN"}` } } } }, null, 2);

  async function create() {
    try {
      setToken((await api<{ token: string }>("/api/tokens", "POST")).token);
      setStatus("");
    } catch (e) {
      setStatus((e as Error).message);
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(config);
    setStatus("Copied.");
  }

  return (
    <Dialog title="Use Twiggy in another assistant" onClose={onClose}>
      <div className="form">
        <p className="hint">Create a token, then paste this into Cursor&apos;s <code>mcp.json</code> or any client that takes a URL and headers. The README covers Claude Desktop and MCP Inspector.</p>
        <pre tabIndex={0}>{config}</pre>
        <div className="actions">
          {token ? <button className="primary" onClick={copy}>Copy config</button> : <button className="primary" onClick={create}>Create token</button>}
          <span role="status">{status}</span>
        </div>
        <p className="hint">The token can order food as you for 60 days. It is shown only now, so treat it like a password.</p>
      </div>
    </Dialog>
  );
}
