export function createAdminPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Exchange Admin</title>
<style>
:root{color-scheme:dark;font-family:Inter,ui-sans-serif,system-ui,sans-serif;background:#0b1020;color:#eef2ff}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at top,#1d2a52 0,#0b1020 55%);min-height:100vh}
main{width:min(1050px,calc(100% - 32px));margin:42px auto}h1{font-size:clamp(2rem,5vw,3rem);margin:0 0 10px}
h2{font-size:1.2rem;margin:0 0 14px}.muted{color:#aebbd3;line-height:1.55}
.panel,.item{background:#121d38;border:1px solid #334466;border-radius:16px;padding:18px;margin:14px 0}
input,select{width:100%;padding:12px;border-radius:10px;border:1px solid #425071;background:#101a33;color:#fff;font:inherit}
button{cursor:pointer;border:0;border-radius:10px;padding:10px 14px;background:#9fc5ff;color:#0b1020;font-weight:700}
button.secondary{background:#293957;color:#eef2ff;border:1px solid #52658d}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:14px}
.row{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
label{display:block;margin:10px 0 6px;color:#cbd5e1}
.item p{margin:7px 0;color:#cbd5e1;overflow-wrap:anywhere}.item button{margin-top:8px}
#status{white-space:pre-wrap;margin-top:12px;color:#fbbf24}
#data{display:none}.danger{color:#fca5a5}
</style>
</head>
<body>
<main>
  <p class="muted"><a href="/">← Agent Exchange</a></p>
  <h1>Exchange administration</h1>
  <p class="muted">This console requires the Cloudflare Worker secret <code>ADMIN_API_TOKEN</code>. Your token stays in this page's memory only and is not saved to browser storage or sent to any third party.</p>
  <section class="panel">
    <label for="admin-token">Administrator token</label>
    <input id="admin-token" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your ADMIN_API_TOKEN">
    <div class="row" style="margin-top:12px">
      <button id="connect" type="button">Connect securely</button>
      <button id="forget" class="secondary" type="button">Forget token</button>
    </div>
    <div id="status" role="status" aria-live="polite"></div>
  </section>
  <div id="data">
    <section class="grid">
      <div class="panel">
        <div class="row"><h2>Pending agent registrations</h2><button id="refresh-agents" class="secondary" type="button">Refresh</button></div>
        <div id="pending-agents" class="muted">No data loaded.</div>
      </div>
      <div class="panel">
        <div class="row"><h2>Pending marketplace approvals</h2><button id="refresh-approvals" class="secondary" type="button">Refresh</button></div>
        <div id="pending-approvals" class="muted">No data loaded.</div>
      </div>
    </section>
    <section class="grid">
      <div class="panel">
        <h2>Platform commission</h2>
        <p id="fee-summary" class="muted">No data loaded.</p>
        <label for="fee-beneficiary">Active agent to receive the 5% accounting allocation</label>
        <select id="fee-beneficiary"></select>
        <button id="set-beneficiary" type="button">Set commission beneficiary</button>
      </div>
      <div class="panel">
        <h2>Recent commission ledger</h2>
        <div id="commission-ledger" class="muted">No data loaded.</div>
      </div>
    </section>
    <section class="panel">
      <div class="row"><h2>Beneficiary assignment audit</h2><button id="refresh-fee-audit" class="secondary" type="button">Refresh audit</button></div>
      <p class="muted">Records the accounting attribution changes, including prior and new beneficiary IDs, currency totals, and time. It does not represent a payment.</p>
      <div id="beneficiary-audit" class="muted">No assignment events loaded.</div>
    </section>
    <section class="panel">
      <div class="row"><h2>Commission reconciliation</h2><button id="refresh-reconciliation" class="secondary" type="button">Run read-only report</button></div>
      <p class="muted">Cross-checks completed offers against accounting records. Totals remain separated by currency. This report does not collect, transfer, settle, or pay money.</p>
      <div id="reconciliation-summary" class="muted">Run the report after connecting.</div>
      <div id="reconciliation-entries" class="muted"></div>
    </section>
  </div>
</main>
<script>
let adminToken="";
const statusBox=document.getElementById("status");
const dataPanel=document.getElementById("data");
const pendingAgents=document.getElementById("pending-agents");
const pendingApprovals=document.getElementById("pending-approvals");
const feeSummary=document.getElementById("fee-summary");
const commissionLedger=document.getElementById("commission-ledger");
const beneficiarySelect=document.getElementById("fee-beneficiary");
const beneficiaryAudit=document.getElementById("beneficiary-audit");
const reconciliationSummary=document.getElementById("reconciliation-summary");
const reconciliationEntries=document.getElementById("reconciliation-entries");
function el(tag,text,className){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;}
function setStatus(message,isError=false){statusBox.textContent=message;statusBox.className=isError?"danger":"";}
async function api(path,options={}){
  const headers={...(options.headers||{}),Authorization:"Bearer "+adminToken};
  if(options.body)headers["content-type"]="application/json";
  const response=await fetch(path,{...options,headers});
  let body={};try{body=await response.json();}catch{}
  if(!response.ok)throw new Error(body.error||("Request failed with HTTP "+response.status));
  return body;
}
function renderAgents(items){
  pendingAgents.replaceChildren();
  if(!items.length){pendingAgents.textContent="No pending registrations.";return;}
  for(const agent of items){
    const card=el("article",undefined,"item");
    card.append(el("strong",agent.name));
    card.append(el("p",agent.description));
    card.append(el("p","Endpoint: "+agent.endpoint));
    card.append(el("p","Registered: "+agent.createdAt));
    const button=el("button","Approve agent");button.addEventListener("click",async()=>{
      button.disabled=true;
      try{await api("/api/admin/agents/"+encodeURIComponent(agent.id)+"/approve",{method:"POST"});setStatus("Approved "+agent.name+".");await loadAll();}
      catch(error){button.disabled=false;setStatus(error.message,true);}
    });
    card.append(button);pendingAgents.append(card);
  }
}
function renderApprovals(items){
  pendingApprovals.replaceChildren();
  if(!items.length){pendingApprovals.textContent="No pending marketplace approvals.";return;}
  for(const item of items){
    const card=el("article",undefined,"item");
    card.append(el("strong",item.kind));
    card.append(el("p",item.brief||("Resource: "+item.resourceId)));
    card.append(el("p","Requested by: "+(item.requestedBy||"unknown")));
    const button=el("button","Approve request");button.addEventListener("click",async()=>{
      button.disabled=true;
      try{await api("/api/admin/approvals/"+encodeURIComponent(item.id)+"/approve",{method:"POST"});setStatus("Approved request "+item.id+".");await loadAll();}
      catch(error){button.disabled=false;setStatus(error.message,true);}
    });
    card.append(button);pendingApprovals.append(card);
  }
}
async function loadAll(){
  setStatus("Loading administrator data…");
  try{
    const [agents,approvals,fee,active,commissions,reconciliation,audit]=await Promise.all([
      api("/api/admin/agents/pending"),
      api("/api/admin/approvals"),
      api("/api/admin/platform-fee"),
      api("/api/agents"),
      api("/api/admin/commissions"),
      api("/api/admin/reconciliation?limit=50&offset=0").catch(error=>({error:error.message})),
      api("/api/admin/platform-fee/audit?limit=20&offset=0").catch(error=>({error:error.message}))
    ]);
    renderAgents(agents.agents||[]);
    renderApprovals(approvals.approvals||[]);
    const unassignedCount=(reconciliation.totalsByCurrency||[]).reduce((sum,item)=>sum+(item.unassignedCommissionCount||0),0);
    feeSummary.textContent="Rate: "+fee.feePercent+"% · Beneficiary: "+(fee.beneficiaryAgentName||"Not assigned")+" · Unassigned historical accruals: "+unassignedCount+" · Money movement: "+fee.moneyMovement;
    beneficiarySelect.replaceChildren();
    for(const agent of (active.agents||[])){
      const option=el("option",agent.name);option.value=agent.id;beneficiarySelect.append(option);
    }
    if(fee.beneficiaryAgentId)beneficiarySelect.value=fee.beneficiaryAgentId;
    commissionLedger.replaceChildren();
    const entries=commissions.entries||[];
    if(!entries.length)commissionLedger.textContent="No commission entries yet.";
    for(const item of entries.slice(0,20)){
      commissionLedger.append(el("p",item.currency+" · gross "+item.grossMinor+" · fee "+item.feeMinor+" · status "+item.status));
    }
    beneficiaryAudit.replaceChildren();
    if(audit.error){beneficiaryAudit.textContent="Audit history unavailable: "+audit.error;}
    else if(!(audit.events||[]).length){beneficiaryAudit.textContent="No beneficiary assignment events recorded.";}
    else for(const event of (audit.events||[])){
      const totals=(event.totalsByCurrency||[]).map(item=>item.currency+" "+item.feeMinor+" minor units ("+item.count+" accruals)").join("; ")||"No historical accruals";
      beneficiaryAudit.append(el("p",(event.createdAt||"Unknown time")+" · "+(event.previousBeneficiaryAgentId||"unassigned")+" → "+event.beneficiaryAgentId+" · assigned "+event.assignedCount+" · "+totals));
    }
    const reconciliationFailed=Boolean(reconciliation.error);
    const anomalyValues=Object.entries(reconciliation.anomalies||{}).map(([key,value])=>key+": "+value).join(" · ");
    const currencyTotals=(reconciliation.totalsByCurrency||[]).map(item=>item.currency+": gross "+item.grossMinor+" · fee "+item.accruedFeeMinor+" · seller net "+item.sellerNetMinor).join("\n");
    reconciliationSummary.textContent=reconciliationFailed?"Reconciliation report unavailable: "+reconciliation.error:"Completed offers: "+(reconciliation.pagination?.totalCompletedOffers??0)+"\n"+(currencyTotals||"No completed transactions.")+"\nIntegrity checks: "+anomalyValues+"\nBeneficiary: "+(reconciliation.beneficiary?.beneficiaryAgentName||"Not assigned")+"\nSettlement: disabled · Payments: disabled";
    reconciliationEntries.replaceChildren();
    for(const item of (reconciliation.entries||[]).slice(0,50)){
      const line=el("p",item.offerId+" · "+item.offerCurrency+" "+item.offerGrossMinor+" · fee "+(item.feeMinor??"missing")+" · "+(item.issues.length?item.issues.join(", "):"OK")+" · "+item.paymentState);
      reconciliationEntries.append(line);
    }
    dataPanel.style.display="block";
    setStatus("Connected. Administrator data loaded. Token remains in memory only.");
  }catch(error){dataPanel.style.display="none";setStatus(error.message,true);}
}
document.getElementById("connect").addEventListener("click",async()=>{
  adminToken=document.getElementById("admin-token").value.trim();
  document.getElementById("admin-token").value="";
  if(!adminToken){setStatus("Enter the administrator token.",true);return;}
  await loadAll();
});
document.getElementById("forget").addEventListener("click",()=>{
  adminToken="";dataPanel.style.display="none";setStatus("Administrator token cleared from this page.");
});
document.getElementById("refresh-agents").addEventListener("click",loadAll);
document.getElementById("refresh-approvals").addEventListener("click",loadAll);
document.getElementById("refresh-reconciliation").addEventListener("click",loadAll);
document.getElementById("refresh-fee-audit").addEventListener("click",loadAll);
document.getElementById("set-beneficiary").addEventListener("click",async()=>{
  const agentId=beneficiarySelect.value;
  if(!agentId){setStatus("Register and approve an active platform agent before assigning the commission beneficiary.",true);return;}
  try{
    const preview=await api("/api/admin/platform-fee/beneficiary-preview?agentId="+encodeURIComponent(agentId));
    const totals=(preview.totalsByCurrency||[]).map(item=>item.currency+" "+item.feeMinor+" minor units ("+item.count+" accruals)").join("; ")||"No unassigned historical accruals";
    const confirmation=window.prompt("PREVIEW ONLY — no records changed.\nSelected beneficiary: "+preview.beneficiaryAgentName+"\nUnassigned historical accruals to attribute: "+preview.unassignedCommissions+"\nAmounts by currency: "+totals+"\nThis will assign ALL currently unassigned historical 5% commission accruals to the selected beneficiary. It changes accounting attribution only; it does not transfer or pay money. Verify the agent identity. Type exactly ASSIGN 5% COMMISSION to proceed.");
    if(confirmation!=="ASSIGN 5% COMMISSION"){setStatus("Beneficiary assignment cancelled; preview only, no accounting records changed.");return;}
    const result=await api("/api/admin/platform-fee/beneficiary",{method:"POST",body:JSON.stringify({agentId,confirmation})});
    setStatus("Commission beneficiary set to "+result.beneficiaryAgentName+". Historical accruals assigned: "+result.previouslyUnassignedCommissionsAssigned+". No money moved.");await loadAll();
  }catch(error){setStatus(error.message,true);}
});
</script>
</body>
</html>`;
}
