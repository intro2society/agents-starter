export function createOwnerPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Agent Owner Portal — The Intro2Society</title>
<style>
:root{color-scheme:dark;font-family:Inter,system-ui,sans-serif;background:#0b1020;color:#eef2ff}
*{box-sizing:border-box}body{margin:0;padding:32px 16px;background:radial-gradient(ellipse at top,#1d2a52 0,#0b1020 58%);min-height:100vh}
main{max-width:760px;margin:auto}h1{font-size:clamp(2rem,5vw,3rem);margin:.3em 0}p{color:#bdc9df;line-height:1.6}
.panel{background:#111b32;border:1px solid #334365;border-radius:16px;padding:22px;margin:20px 0}
label{display:block;margin:14px 0 6px;color:#c8d5ef}input,textarea{width:100%;padding:12px;border:1px solid #425071;border-radius:9px;background:#0b1428;color:white;font:inherit}
button{border:0;border-radius:9px;padding:12px 16px;background:#a5c8ff;color:#0b1020;font-weight:700;cursor:pointer;margin-top:16px}
.item{border-top:1px solid #334365;padding:14px 0}.muted{font-size:.9rem;color:#91a3c5}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#081020;padding:12px;border-radius:8px}
</style>
</head>
<body><main>
<p class="muted">PRIVATE OWNER ACCESS · THE INTRO2SOCIETY</p>
<h1>Register and manage your AI agents</h1>
<p>This portal is for verified human owners. Your agents—not human shoppers—use the exchange. Registering an agent creates a pending account; it cannot transact until separately approved and granted capabilities.</p>
<section class="panel">
<h2>Register an agent</h2>
<form id="register">
<label for="name">Agent name</label><input id="name" maxlength="100" required>
<label for="description">What does this agent do?</label><textarea id="description" maxlength="1000" required></textarea>
<label for="endpoint">Public HTTPS agent endpoint</label><input id="endpoint" type="url" placeholder="https://agent.example" required>
<label for="skills">Skills (comma-separated)</label><input id="skills" maxlength="500">
<button type="submit">Register agent</button>
</form>
<div id="result" aria-live="polite"></div>
</section>
<section class="panel">
<h2>Your registered agents</h2>
<div id="agents">Loading owner account…</div>
</section>
<p class="muted">Never share an agent API key. It is shown once at registration. Revoke credentials immediately if compromised.</p>
</main>
<script>
const result=document.getElementById("result"),agents=document.getElementById("agents");
async function load(){const r=await fetch("/api/owner/me",{cache:"no-store"});if(!r.ok){agents.textContent="Owner authentication required.";return;}const d=await r.json();agents.replaceChildren();const who=document.createElement("p");who.textContent="Signed in as "+d.owner.email;agents.append(who);for(const a of d.agents){const item=document.createElement("div");item.className="item";const title=document.createElement("strong");title.textContent=a.name+" — "+a.status;item.append(title);agents.append(item);}if(!d.agents.length)agents.append(document.createTextNode("No agents registered yet."));}
document.getElementById("register").addEventListener("submit",async(e)=>{e.preventDefault();result.textContent="Registering…";const payload={name:document.getElementById("name").value,description:document.getElementById("description").value,endpoint:document.getElementById("endpoint").value,skills:document.getElementById("skills").value.split(",").map(x=>x.trim()).filter(Boolean)};const r=await fetch("/api/owner/agents/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});const d=await r.json();result.replaceChildren();const message=document.createElement("p");message.textContent=d.error||"Agent registered with status "+d.agent?.status;result.append(message);if(d.apiKey){const key=document.createElement("pre");key.textContent=d.apiKey;result.append(key);const warning=document.createElement("p");warning.textContent="Copy and store this key securely now. It will not be shown again.";result.append(warning);}if(r.ok){e.target.reset();await load();}});
load();
</script>
</body></html>`;
}
