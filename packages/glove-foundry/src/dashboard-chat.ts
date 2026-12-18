/**
 * The Chat page as a messenger, and the inspector behind each reply.
 *
 * A conversation's stored history holds everything the model saw: tool
 * results, runtime context, compaction summaries. The messenger shows only
 * what was actually sent between a person and the agent. Clicking a reply
 * opens the run that produced it beside the conversation: each model request
 * and tool call as a waterfall, and, expanded, the system prompt, the history
 * the request was sent, and tool inputs and results as JSON.
 *
 * `DASHBOARD_CHAT_KIT_SCRIPT` is plain functions over a transcript, runs and a
 * trace, so tests evaluate this same source. `DASHBOARD_CHAT_SCRIPT` renders,
 * and runs in the page script after dashboard-run.ts, whose helpers it uses.
 */
export const DASHBOARD_CHAT_KIT_SCRIPT = String.raw`
/* A person's own message: not tool results, runtime state, a compaction or a skill's injected text. */
function chatIsHuman(message){
  return Boolean(message)&&message.sender==="user"&&!message.framework_context&&!message.transient&&!message.is_compaction&&!message.is_compaction_request&&!message.is_skill_injection&&!(message.tool_results||[]).length;
}
/* A reply the agent sent: an agent message with text. Tool calls alone aren't sent to anyone. */
function chatIsReply(message){
  return Boolean(message)&&message.sender==="agent"&&!message.framework_context&&!message.is_compaction&&String(message.text||"").trim().length>0;
}
function chatPlainText(input){
  if(typeof input==="string")return input;
  if(Array.isArray(input))return input.filter(part=>part&&part.type==="text").map(part=>String(part.text||"")).join("\n");
  return"";
}
function chatNorm(text){return String(text??"").replace(/\s+/g," ").trim()}
/*
 * The messenger's entries: each person's message, and each reply with the
 * person's message it answers and the tool calls made since the last entry.
 * index is the message's position in the list given.
 */
function chatTimeline(messages){
  const entries=[];let prompt=null;let tools=0;
  (messages||[]).forEach((message,index)=>{
    if(chatIsHuman(message)){
      prompt={index,text:message.pre_modified_text||message.text||""};
      entries.push({kind:"human",index,message});tools=0;return;
    }
    if(message&&message.sender==="agent")tools+=(message.tool_calls||[]).length;
    if(chatIsReply(message)){entries.push({kind:"reply",index,message,promptIndex:prompt?prompt.index:null,promptText:prompt?prompt.text:"",tools});tools=0}
  });
  return entries;
}
/* The text a run was started with, when a message started it. */
function chatRunInputText(run){const input=run&&run.input;return input&&typeof input==="object"?chatPlainText(input.message):""}
/*
 * Which runs may have produced a reply, likeliest first. Runs carry the
 * message that started them, so the n-th time a person sent this text is
 * likely the n-th run started with it. The rest follow by distance in time.
 * runs: the conversation's runs, oldest first.
 */
function chatReplyRunOrder(runs,entry,timeline){
  const list=[...(runs||[])];if(!list.length)return[];
  const prompt=chatNorm(entry.promptText);
  let guess=-1;
  if(prompt){
    const matching=list.map((run,index)=>({run,index})).filter(item=>chatNorm(chatRunInputText(item.run))===prompt);
    const occurrence=(timeline||[]).filter(item=>item.kind==="human"&&item.index<=(entry.promptIndex??-1)&&chatNorm(item.message.pre_modified_text||item.message.text)===prompt).length-1;
    if(matching.length)guess=(matching[Math.max(0,Math.min(matching.length-1,occurrence))]||matching[matching.length-1]).index;
  }
  if(guess<0)guess=list.length-1;
  const order=list.map((run,index)=>({run,index})).sort((a,b)=>Math.abs(a.index-guess)-Math.abs(b.index-guess)||b.index-a.index).map(item=>item.run);
  return order;
}
/* The model request in a trace whose response is this reply's text, or null. */
function traceReplyRequest(trace,text){
  const want=chatNorm(text);if(!want||!trace)return null;
  const same=candidate=>{const value=chatNorm(candidate);if(!value)return false;if(value===want)return true;const head=Math.min(value.length,want.length,2000);return head>=200&&value.slice(0,head)===want.slice(0,head)};
  const models=(trace.items||[]).filter(item=>item.kind==="model");
  for(let i=models.length-1;i>=0;i--){
    const item=models[i];
    if((item.response||[]).some(message=>same(message&&message.text))||same(item.streamed))return item;
  }
  return null;
}
/* JSON a tool returned inside a string, opened up so it reads as JSON. */
function chatUnwrapJson(value,depth){
  depth=depth||0;
  if(depth>8)return value;
  if(typeof value==="string"){
    const text=value.trim();
    if(/^[\[{]/.test(text)){try{const parsed=JSON.parse(text);if(parsed&&typeof parsed==="object")return chatUnwrapJson(parsed,depth+1)}catch{}}
    return value;
  }
  if(Array.isArray(value))return value.map(item=>chatUnwrapJson(item,depth+1));
  if(value&&typeof value==="object"){const out={};for(const key of Object.keys(value))out[key]=chatUnwrapJson(value[key],depth+1);return out}
  return value;
}
`;

export const DASHBOARD_CHAT_SCRIPT = String.raw`
${DASHBOARD_CHAT_KIT_SCRIPT}
/* ---- JSON boxes: pretty-printed and coloured, so a tool's input and result read as written. ---- */
function jsonPrettyHtml(value){
  let text;
  try{text=JSON.stringify(chatUnwrapJson(value),null,2)}catch{text=String(value)}
  if(text===undefined)return'<span class="jx-z">not recorded</span>';
  const pattern=/("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+\-]?\d+)?/g;
  let html="";let last=0;let match;
  while((match=pattern.exec(text))){
    html+=esc(text.slice(last,match.index));
    if(match[1])html+=match[2]?'<span class="jx-k">'+esc(match[1])+'</span>'+esc(match[2]):'<span class="jx-s">'+esc(match[1])+'</span>';
    else if(match[3])html+='<span class="jx-b">'+match[3]+'</span>';
    else if(match[0]==="null")html+='<span class="jx-z">null</span>';
    else html+='<span class="jx-n">'+esc(match[0])+'</span>';
    last=pattern.lastIndex;
  }
  return html+esc(text.slice(last));
}
function jsonBox(label,value,note,tone){
  let copy="";try{copy=JSON.stringify(chatUnwrapJson(value),null,2)??""}catch{}
  return'<div class="json-box'+(tone?" "+attr(tone):"")+'"><div class="json-box-head"><span class="json-box-label">'+esc(label)+'</span>'+(note?'<span class="json-box-note">'+esc(note)+'</span>':"")+(copy?copyButton(copy,label):"")+'</div><pre class="json-pre">'+jsonPrettyHtml(value)+'</pre></div>';
}

/* ---- Messenger ---- */
function chatViewMode(){return state.chat.view==="full"?"full":"messenger"}
function setChatViewMode(mode){state.chat.view=mode;try{localStorage.setItem("foundry.chat.view",mode)}catch{}renderChat()}
try{const saved=localStorage.getItem("foundry.chat.view");if(saved==="full"||saved==="messenger")state.chat.view=saved}catch{}
function messengerAttachments(message){
  const parts=messageAttachments(message);
  return parts.length?'<div class="message-attachments">'+parts.map(part=>'<span>'+icon(part.type==="image"?"overview":"paperclip")+'<b>'+esc(part.name||part.type)+'</b><small>'+esc(part.source?.media_type||part.type)+'</small></span>').join("")+'</div>':"";
}
function renderMessengerEntry(entry,pending){
  const message=entry.message;
  if(entry.kind==="human"){
    const text=message.pre_modified_text||message.text||"";
    return'<article class="chat-message user messenger'+(pending?" optimistic":"")+'"><div class="message-avatar">Y</div><div class="message-body">'+(pending?'<header><span>sending</span></header>':"")+(text?'<div class="message-text">'+esc(text)+'</div>':"")+messengerAttachments(message)+'</div></article>';
  }
  const selected=state.chat.inspect&&state.chat.inspect.key===entry.key;
  const hint=(entry.tools?count(entry.tools,"tool call")+" · ":"")+(entry.live?"Live trace":"See what happened");
  return'<article class="chat-message agent messenger reply'+(selected?" inspected":"")+(entry.live?" live":"")+'" data-inspect-reply="'+attr(entry.key)+'" role="button" tabindex="0" aria-label="Open the trace behind this reply"><div class="message-avatar">'+icon("agent")+'</div><div class="message-body"><div class="message-text">'+esc(message.text||"")+'</div>'+messengerAttachments(message)+'<span class="reply-hint">'+icon("network")+esc(hint)+icon("caretRight")+'</span></div></article>';
}
/* The messenger's entries for the page of history on screen, keyed by their place in the whole conversation. */
function messengerEntries(transcript,live){
  const offset=transcript?.page?.offset||0;
  const entries=chatTimeline(transcript?.messages||[]).map(entry=>({...entry,key:String(offset+entry.index)}));
  if(live)entries.push({kind:"reply",key:"live:"+live.runId,message:live.message,promptText:"",tools:0,live:true,runId:live.runId});
  return entries;
}

/* ---- The run behind a reply ---- */
function inspectorEntry(){
  const inspect=state.chat.inspect;if(!inspect)return null;
  return(state.chat.entries||[]).find(entry=>entry.key===inspect.key)||inspect.entry||null;
}
async function locateReplyRun(agentId,conversationId,entry){
  if(entry.runId)return{runId:entry.runId,requestKey:"",confirmed:true};
  const cacheKey=agentId+":"+conversationId+":"+entry.key+":"+chatNorm(entry.message.text).slice(0,80);
  const cached=state.chat.replyRuns[cacheKey];if(cached)return cached;
  const runs=[...chatRuns(agentId,conversationId)].sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  const order=chatReplyRunOrder(runs,entry,state.chat.entries||[]).slice(0,24);
  const check=async run=>{await ensureRunEvents(run.id);const item=traceReplyRequest(buildRunTrace(runEventsFor(run.id),run),entry.message.text);return item?{runId:run.id,requestKey:item.key,confirmed:true}:null};
  /* The likeliest run alone, then the rest a few at a time. */
  for(let start=0;start<order.length;start+=start===0?1:6){
    const batch=order.slice(start,start===0?1:start+6);
    const found=(await Promise.all(batch.map(run=>check(run).catch(()=>null)))).find(Boolean);
    if(found){state.chat.replyRuns[cacheKey]=found;return found}
  }
  return order[0]?{runId:order[0].id,requestKey:"",confirmed:false}:null;
}
async function inspectReply(key){
  const entry=(state.chat.entries||[]).find(item=>item.key===key);if(!entry)return;
  const agentId=state.chat.agentId;const conversationId=state.chat.conversationId;
  state.chat.inspect={key,entry,status:"loading",runId:"",requestKey:"",confirmed:false,error:""};
  renderChat();
  try{
    const found=await locateReplyRun(agentId,conversationId,entry);
    if(!state.chat.inspect||state.chat.inspect.key!==key)return;
    if(found){Object.assign(state.chat.inspect,found,{status:"ready"});await ensureRunEvents(found.runId)}
    else state.chat.inspect.status="none";
  }catch(error){if(state.chat.inspect&&state.chat.inspect.key===key){state.chat.inspect.status="error";state.chat.inspect.error=error.message}}
  if(route().section==="chat")renderChat();
}
function closeInspector(){state.chat.inspect=null;renderChat()}
/* Keeps a live run's trace current while its reply is open. */
async function refreshInspector(){
  const inspect=state.chat.inspect;if(!inspect||!inspect.runId)return;
  const run=state.runs.find(item=>item.id===inspect.runId);
  if(run&&isLiveRun(run))await ensureRunEvents(run.id);
  else if(!state.runEvents[inspect.runId])await ensureRunEvents(inspect.runId);
}

function riStepSummary(item){
  if(item.kind==="model")return(item.model||"model")+(item.messages.length?" · "+count(item.messages.length,"message"):"")+(item.tokensIn!==undefined?" · "+fmtTokens(item.tokensIn)+" → "+fmtTokens(item.tokensOut)+" tokens":"");
  if(item.kind==="tool")return item.via==="repl"?"called from the REPL"+(item.fn?" · "+item.fn+"()":""):tracePreview(item.input,90);
  return tracePreview(item.prompt,90);
}
function riMessageHtml(message,key,isNew){
  if(!message)return'<article class="tm missing"><header><span class="tm-role">Not retained</span></header><p class="tm-note">An earlier request recorded this message, and its events are no longer retained.</p></article>';
  const role=traceRole(message);let body="";
  const toolText=(message.tool_results||[]).length&&message.text==="tool results";
  if(message.text&&!toolText)body+='<div class="tm-text">'+esc(message.text)+'</div>';
  if(message.text_chars)body+='<p class="tm-note">Recorded the first '+esc(message.text.length.toLocaleString())+' of '+esc(message.text_chars.toLocaleString())+' characters.</p>';
  const media=(message.content||[]).filter(part=>part.type!=="text");
  if(media.length)body+='<div class="tm-media-row">'+media.map(part=>'<span class="tm-media">'+icon("paperclip")+esc(part.type)+(part.name?" · "+esc(part.name):"")+'</span>').join("")+'</div>';
  const boxes=[];
  (message.tool_calls||[]).forEach(call=>boxes.push(jsonBox("Call · "+call.tool_name,call.input_args,call.id?short(call.id):"","call")));
  (message.tool_results||[]).forEach(result=>{
    /* Recorded results are flat; a stored Glove message nests them under result. */
    const outcome=result.result&&typeof result.result==="object"?result.result:result;
    const note=[outcome.status,Number.isFinite(result.duration_ms)?durationText(result.duration_ms):""].filter(Boolean).join(" · ");
    boxes.push((outcome.message?'<p class="tm-note'+(outcome.status==="error"?" ri-error":"")+'">'+esc(outcome.message)+'</p>':"")+jsonBox("Result · "+result.tool_name,outcome.data,note,outcome.status==="error"?"error":"result"));
  });
  if(boxes.length)body+='<div class="tm-boxes">'+boxes.join("")+'</div>';
  return'<article class="tm '+role.cls+(isNew?" new":"")+'"><header><span class="tm-role">'+esc(role.label)+'</span>'+(isNew?'<span class="tm-new">new</span>':"")+'</header>'+(body||'<p class="tm-note">Empty.</p>')+'</article>';
}
function riHistoryHtml(item,key){
  const messages=item.messages||[];const newFrom=Math.max(0,Math.min(messages.length,item.newFrom||0));
  const earlier=messages.slice(0,newFrom);const fresh=messages.slice(newFrom);
  return(earlier.length?'<details class="msg-earlier" data-persist="'+attr(key)+':earlier"><summary>'+count(earlier.length,"earlier message")+' <span class="muted">· expand to read the whole history</span></summary>'+earlier.map((message,index)=>riMessageHtml(message,key+":"+index,false)).join("")+'</details>':"")
    +(fresh.length?fresh.map((message,index)=>riMessageHtml(message,key+":"+(newFrom+index),Boolean(earlier.length))).join(""):'<p class="dt-note">No messages.</p>');
}
function riSection(key,title,meta,body,open){
  return'<details class="ri-sub" data-persist="'+attr(key)+'"'+(open?" open":"")+'><summary>'+icon("caretRight","icon ri-caret")+'<b>'+esc(title)+'</b>'+(meta?'<span>'+esc(meta)+'</span>':"")+'</summary><div class="ri-sub-body">'+body+'</div></details>';
}
function riModelBody(item,key){
  if(item.legacy)return'<p class="dt-note">This run was recorded without what each request was sent. Its response is below.</p>'+riSection(key+":response","Response","",(item.response||[]).map((message,index)=>riMessageHtml(message,key+":r"+index,false)).join(""),true);
  let html="";
  const prompt=item.systemPrompt===undefined?'<p class="dt-note">This request’s system prompt ('+esc((item.promptChars||0).toLocaleString())+' characters) was recorded with an earlier request whose events are no longer retained.</p>':item.systemPrompt?'<div class="dt-bar"><span>'+esc((item.promptChars??item.systemPrompt.length).toLocaleString())+' characters</span>'+copyButton(item.systemPrompt,"system prompt")+'</div><pre class="dt-pre ri-prompt">'+esc(item.systemPrompt)+'</pre>':'<p class="dt-note">The system prompt was empty.</p>';
  html+=riSection(key+":prompt","System prompt",item.promptChars?item.promptChars.toLocaleString()+" chars":"",prompt,false);
  html+=riSection(key+":history","History",count((item.messages||[]).length,"message")+(item.newFrom?" · "+((item.messages||[]).length-item.newFrom)+" new":""),riHistoryHtml(item,key+":h"),true);
  if((item.context||[]).length)html+=riSection(key+":context","Runtime context",count(item.context.length,"entry","entries"),item.context.map((message,index)=>'<article class="tm runtime"><header><span class="tm-role">Context '+(index+1)+'</span></header><div class="tm-text">'+esc(message.text)+'</div></article>').join(""),false);
  if(item.toolNames.length)html+=riSection(key+":tools","Tools offered",String(item.toolNames.length),item.tools?item.tools.map(tool=>'<details class="tool-def" data-persist="'+attr(key+":tool:"+tool.name)+'"><summary><b>'+esc(tool.name)+'</b><span>'+esc(tracePreview(tool.description,90))+'</span></summary><p class="dt-note">'+esc(tool.description)+'</p>'+jsonBox("Input schema",tool.input_schema)+'</details>').join(""):'<div class="cap-list">'+item.toolNames.map(name=>'<span class="cap">'+esc(name)+'</span>').join("")+'</div>',false);
  const response=item.status==="pending"?'<p class="dt-note">Waiting for the model.</p>'
    :(item.error?'<div class="alert danger"><span class="symbol">'+icon("warning")+'</span><div><b>The request '+esc(item.status==="aborted"?"was aborted":"failed")+'.</b><p>'+esc(item.error)+'</p></div></div>':"")
      +(item.response||[]).map((message,index)=>riMessageHtml(message,key+":r"+index,false)).join("");
  html+=riSection(key+":response","Response",[item.stopReason,Number.isFinite(item.ttftMs)?"first token "+durationText(item.ttftMs):""].filter(Boolean).join(" · "),response,true);
  return html;
}
function riToolBody(item){
  let html="";
  if(item.approval)html+='<p class="dt-note">Approval '+esc(item.approval.status)+(item.approval.settledAt?" · "+esc(fmtTime(item.approval.settledAt)):"")+'</p>';
  const phases=itemPhases(item);
  if(phases.length)html+='<p class="dt-note ri-phases">'+phases.map(phase=>esc(phase[0])+" "+esc(durationText(phase[1]))).join(" → ")+'</p>';
  if(item.via!=="repl"||item.input!==undefined)html+=jsonBox("Input",item.input,"","call");
  if(item.result){
    const failed=item.status==="error"||item.status==="denied";
    if(item.result.message)html+='<p class="dt-note'+(failed?" ri-error":"")+'">'+esc(item.result.message)+'</p>';
    html+=jsonBox("Result",item.result.data,item.status,failed?"error":"result");
  }else html+='<p class="dt-note">'+(item.status==="pending"?"Still running.":"No result recorded.")+'</p>';
  return html;
}
function riStep(item,trace,runId,replyKey){
  const key="ri:"+runId+":"+item.key;
  const failed=["error","aborted","denied","limit"].includes(item.status);
  const isReply=item.key===replyKey;
  const body=item.kind==="model"?riModelBody(item,key):item.kind==="tool"?riToolBody(item):'<p class="dt-note">'+esc(item.prompt||"")+'</p>'+(item.message?jsonBox("Returned",item.message):"");
  return'<details class="ri-step kind-'+attr(item.kind)+(failed?" failed":"")+(isReply?" is-reply":"")+(item.depth?" nested":"")+'" data-persist="'+attr(key)+'"'+(isReply?" open":"")+(item.depth?' style="--depth:'+Math.min(item.depth,6)+'"':"")+'>'
    +'<summary><i class="ri-glyph"></i><span class="ri-name"><b>'+esc(item.name)+'</b>'+(isReply?'<em>this reply</em>':"")+'<small>'+esc(riStepSummary(item))+'</small></span><span class="ri-status">'+itemStatus(item)+'</span><span class="ri-time mono">'+(item.status==="pending"?"…":esc(durationText(item.durationMs)))+'</span><span class="ri-wf">'+wfBar(item,trace)+'</span></summary>'
    +'<div class="ri-body">'+body+'</div></details>';
}
function renderInspector(agent,conversation){
  const inspect=state.chat.inspect;if(!inspect)return"";
  const entry=inspectorEntry();
  const head=title=>'<header class="ri-head"><div><span class="eyebrow">Behind this reply</span><h2>'+title+'</h2></div><button class="button icon-button" type="button" data-close-inspector aria-label="Close" title="Close (Esc)">'+icon("close")+'</button></header>';
  const quote=entry?'<blockquote class="ri-quote">'+esc(tracePreview(entry.message.text,320))+'</blockquote>':"";
  if(inspect.status==="loading")return'<aside class="reply-inspector">'+head("Finding the run")+'<div class="ri-scroll">'+quote+skeleton(6)+'<p class="dt-note">Reading this conversation’s runs for the request that sent this reply…</p></div></aside>';
  if(inspect.status==="error")return'<aside class="reply-inspector">'+head("Couldn’t open the trace")+'<div class="ri-scroll">'+quote+'<div class="form-error">'+esc(inspect.error)+'</div></div></aside>';
  if(inspect.status==="none"||!inspect.runId)return'<aside class="reply-inspector">'+head("No run found")+'<div class="ri-scroll">'+quote+empty("No retained run sent this reply","The runtime keeps a limited number of events. Runs older than that, or from another process, can’t be traced here.")+'</div></aside>';
  const run=state.runs.find(item=>item.id===inspect.runId)||{id:inspect.runId,status:"completed",createdAt:""};
  const trace=buildRunTrace(runEventsFor(run.id),run);
  const items=trace.items;
  const totals=trace.totals;
  const stats=[
    ["Duration",durCell(run)],
    ["Requests",esc(totals.requests)],
    ["Tool calls",esc(totals.tools)],
    ["Tokens",esc(fmtTokens(totals.tokensIn))+" → "+esc(fmtTokens(totals.tokensOut))],
    totals.errors?["Errors",'<span class="st err">'+esc(totals.errors)+'</span>']:null,
  ].filter(Boolean).map(stat=>'<div class="ri-stat"><label>'+esc(stat[0])+'</label><strong>'+stat[1]+'</strong></div>').join("");
  const note=inspect.confirmed?"":'<div class="ri-guess">'+icon("warning")+'<span>No request in the retained runs returned this exact text. This is the likeliest run, matched by the message that started it.</span></div>';
  let steps="";let turn=0;
  for(const item of items){
    if(trace.turns.length>1&&item.turn&&item.turn!==turn){turn=item.turn;const t=trace.turns[turn-1];if(t)steps+='<div class="ri-turn"><span>'+esc(turnLabel(t))+'</span>'+(Number.isFinite(t.durationMs)?'<span class="mono">'+esc(durationText(t.durationMs))+'</span>':"")+'</div>'}
    steps+=riStep(item,trace,run.id,inspect.requestKey);
  }
  const trail=items.length?'<div class="ri-axis"><span>0</span><span>'+esc(durationText(Math.max(0,trace.end-trace.start)))+'</span></div>'+steps:empty("No steps recorded","This run’s model requests and tool calls aren’t in the retained events.");
  return'<aside class="reply-inspector">'+head('<a href="/runs/'+attr(run.id)+(inspect.requestKey?"?item="+attr(encodeURIComponent(inspect.requestKey)):"")+'" data-link class="ri-run">Run '+esc(short(run.id))+'</a> '+status(run.status))
    +'<div class="ri-scroll" data-scroll-key="reply-inspector:'+attr(run.id)+'">'+quote+note+'<div class="ri-stats">'+stats+'</div>'
    +'<div class="ri-section-title"><span>Waterfall</span><span class="muted">Click a step to see what it was sent and returned</span></div>'+trail
    +'<a class="button ri-open" href="/runs/'+attr(run.id)+(inspect.requestKey?"?item="+attr(encodeURIComponent(inspect.requestKey)):"")+'" data-link>'+icon("external")+' Open the full trace</a></div></aside>';
}
function bindInspector(){
  document.querySelectorAll("[data-inspect-reply]").forEach(node=>{
    const open=()=>{const key=node.dataset.inspectReply;if(state.chat.inspect&&state.chat.inspect.key===key)closeInspector();else void inspectReply(key)};
    node.onclick=event=>{if(event.target.closest("a,button")||String(window.getSelection?.()||"").length)return;open()};
    node.onkeydown=event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();open()}};
  });
  document.querySelectorAll("[data-close-inspector]").forEach(node=>node.onclick=closeInspector);
  document.querySelectorAll("[data-chat-view]").forEach(node=>node.onclick=()=>setChatViewMode(node.dataset.chatView));
}
`;
