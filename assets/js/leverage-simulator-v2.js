/* Interface isolada do Simulador de Alavancagem 2.0. */
(function (host) {
  'use strict';
  var ROOT = 'leverage-simulator-v2'; var KEY = 'eb_leverage_simulator_v2'; var CLOUD = 'leverage_simulator_v2';
  function defaults() { return { schemaVersion: 2, deposit: 3000, leverage: 5, side: 'LONG', mmr: 0, costs: 0, currentPrice: null,
    orders: [{ id: '1', price: 65919, value: 2300, status: 'EXECUTED', seq: 1 }, { id: '2', price: 62000, value: 1000, status: 'EXECUTED', seq: 2 }, { id: '3', price: 56000, value: 2000, status: 'PENDING', seq: 3 }, { id: '4', price: 52000, value: 2000, status: 'PENDING', seq: 4 }] }; }
  var state = defaults();
  var root, lastTickAt = 0, livePrice = null, liveChangePct = null, activeOwner, generation = 0, revision = 0, feedback = "", cloudReady = false, cloudNotice = "", cloudTimers = Object.create(null);
  function money(v) { return v == null || !Number.isFinite(v) ? '—' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' }).format(v); }
  function num(v) {
    var s=String(v == null ? '' : v).trim().replace(/\s/g,'');
    if (!s) return NaN;
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s=s.replace(/\./g,'').replace(',','.');
    else if (/^\d+(,\d+)?$/.test(s)) s=s.replace(',','.');
    else if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
    return Number(s);
  }
  function fmt(v) { return new Intl.NumberFormat('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}).format(v); }
  function quoteValid() { return Number.isFinite(livePrice) && livePrice>0 && Date.now()-lastTickAt<90000; }
  function wrongSide(price, side) { return quoteValid() && (side==='SHORT'?price<=livePrice:price>=livePrice); }
  function orderNumber(id) { var i=state.orders.findIndex(function(o){return o.id===id;}); return i<0?'':String(i+1).padStart(2,'0'); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
  function orderSeq(o, fallback) { return Number.isFinite(Number(o && o.seq)) ? Number(o.seq) : fallback; }
  function ensureSeq(list) { var max = 0; (list || []).forEach(function (o, i) { var s = Number(o && o.seq); if (Number.isFinite(s) && s > max) max = s; }); (list || []).forEach(function (o, i) { if (!Number.isFinite(Number(o.seq))) { max += 1; o.seq = max; } }); return list; }
  function validOrderPrice(o) { return !!(o && Number.isFinite(Number(o.price)) && Number(o.price) > 0); }
  function sortOrders(list, side) {
    var arr = (list || []).map(function (o, i) { return { o: o, i: i }; });
    arr.sort(function (a, b) {
      var ao = a.o, bo = b.o;
      var aInv = !validOrderPrice(ao), bInv = !validOrderPrice(bo);
      if (aInv !== bInv) return aInv ? 1 : -1;
      var ag = ao.status === 'EXECUTED' ? 0 : 1;
      var bg = bo.status === 'EXECUTED' ? 0 : 1;
      if (ag !== bg) return ag - bg;
      var ap = Number(ao.price), bp = Number(bo.price);
      if (ap !== bp) return side === 'SHORT' ? (ap - bp) : (bp - ap);
      var as = orderSeq(ao, a.i), bs = orderSeq(bo, b.i);
      if (as !== bs) return as - bs;
      return a.i - b.i;
    });
    return arr.map(function (x) { return x.o; });
  }
  function user() { try { return host.EstudeAuth && host.EstudeAuth.getUser && host.EstudeAuth.getUser(); } catch(e) { return null; } }
  function owner() { var u=user(); return u&&u.id ? String(u.id) : null; }
  var GUEST_NOTICE = 'Entre na sua conta para salvar suas ordens.';
  function storageKey(uid) { return uid ? KEY+'_'+uid : null; }
  function valid(s) { return !!(s && s.schemaVersion===2 && Number.isFinite(s.deposit) && s.deposit>0 && Number.isFinite(s.leverage) && s.leverage>=1 && ['LONG','SHORT'].includes(s.side) && (s.mmr==null || (Number.isFinite(s.mmr)&&s.mmr>=0&&s.mmr<1)) && (s.costs==null || (Number.isFinite(s.costs)&&s.costs>=0)) && Array.isArray(s.orders) && new Set(s.orders.map(function(o){return o&&o.id;})).size===s.orders.length && s.orders.every(function(o){return o && typeof o.id==='string' && ['EXECUTED','PENDING'].includes(o.status) && Number.isFinite(o.price) && Number.isFinite(o.value) && o.price>=0 && o.value>=0 && (o.status==='PENDING'||(o.price>0&&o.value>0));})); }
  function snapshot() { var s=JSON.parse(JSON.stringify(state)); s.currentPrice=null; return s; }
  function migrate(old) { try { var p=old&&old.params; if(!p||!Array.isArray(p.dcaOrders)||!p.dcaOrders.length)return null; var next={schemaVersion:2,deposit:Number(p.margemCorretora),leverage:Number(p.alavancagemMaxima),side:'LONG',mmr:p.mmrAtivo?0.005:0,costs:0,currentPrice:null,orders:p.dcaOrders.map(function(o,i){return{id:'m'+(i+1),price:Number(o.precoCompra),value:Number(o.valorAportado),status:'EXECUTED'};})}; return valid(next)?next:null; } catch(e) { return null; } }
  function readLocal(uid) { if(!uid) return null; try { var row=JSON.parse(host.localStorage.getItem(storageKey(uid))||'null'); return valid(row)?row:null; } catch(e) { return null; } }
  function writeLocal(uid,s) { if(!uid) return; try { host.localStorage.setItem(storageKey(uid),JSON.stringify(s)); } catch(e) {} }
  function applyState(s) { state=s; ensureSeq(state.orders); state.orders=sortOrders(state.orders,state.side); state.currentPrice=quoteValid()?livePrice:null; }
  function load(uid) { if(!uid){ applyState(defaults()); return; } var row=readLocal(uid); if(row){applyState(row);return;} applyState(defaults()); try { var old=JSON.parse(host.localStorage.getItem('eb_panel_sim')||'null'); if(old && old.owner===uid){ var migrated=migrate(old); if(migrated){migrated.updatedAt=old.updatedAt||null;applyState(migrated);writeLocal(uid,snapshot());} } } catch(e) {} }
  function database() { try { var a=host.EstudeAuth; return Promise.resolve(a&&a.getDatabase?a.getDatabase():null); } catch(e) { return Promise.reject(e); } }
  function persist() {
    revision++; state.updatedAt=new Date().toISOString(); var uid=activeOwner;
    if(!uid){ delete state.cloudUnverified; return; } /* Visitante: somente memória, sem localStorage/Firebase. */
    if(!cloudReady)state.cloudUnverified=true; else delete state.cloudUnverified;
    var data=snapshot(); writeLocal(uid,data);
    if(!cloudReady)return;
    clearTimeout(cloudTimers[uid]); cloudTimers[uid]=setTimeout(function(){ delete cloudTimers[uid]; if(owner()!==uid)return; database().then(function(db){if(db&&owner()===uid)return db.ref('users/'+uid+'/panels/'+CLOUD).set({params:data,updatedAt:data.updatedAt});}).catch(function(){ /* local permanece intacto */ }); },350);
  }
  function model() { return host.LeverageSimulatorV2Engine.calculate(state); }
  function previewLev(){
    if(!root||!host.LeverageSimulatorV2Engine) return;
    var preview={schemaVersion:2,deposit:state.deposit,leverage:state.leverage,side:state.side,mmr:state.mmr||0,costs:state.costs||0,currentPrice:state.currentPrice,orders:state.orders.map(function(o){
      return {id:o.id,price:o.price,value:o.value,status:o.status};
    })};
    root.querySelectorAll('tbody tr').forEach(function(tr){
      var id=tr.dataset.id; var po=preview.orders.find(function(x){return x.id===id;}); if(!po) return;
      var pEl=tr.querySelector('[data-f="price"]'); var vEl=tr.querySelector('[data-f="value"]'); var sEl=tr.querySelector('[data-f="status"]');
      if(pEl){ var pv=num(pEl.value); if(Number.isFinite(pv)) po.price=pv; }
      if(vEl){ var vv=num(vEl.value); if(Number.isFinite(vv)) po.value=vv; }
      if(sEl) po.status=sEl.value==='EXECUTED'?'EXECUTED':'PENDING';
    });
    var r=host.LeverageSimulatorV2Engine.calculate(preview);
    var lastExecId=null; for(var i=preview.orders.length-1;i>=0;i--){ if(preview.orders[i].status==='EXECUTED'){ lastExecId=preview.orders[i].id; break; } }
    root.querySelectorAll('tbody tr').forEach(function(tr){
      var id=tr.dataset.id; var po=preview.orders.find(function(x){return x.id===id;}); var cell=tr.querySelector('.lv2-lev');
      if(!po||!cell) return;
      var info=r.ok && r.orderLeverages ? r.orderLeverages[id] : null;
      var lev=null, unavailable=false, show=false;
      if(po.status==='EXECUTED'){ show=(id===lastExecId); lev=r.ok?r.currentLeverage:null; }
      else {
        if(info && info.status==='UNAVAILABLE') unavailable=true;
        else if(info && info.status==='OK') { lev=info.leverage; show=true; }
        else { unavailable=!!(r && r.issue); show=true; }
        if(po.price<=0||po.value<=0){ show=false; unavailable=false; }
      }
      cell.className='lv2-lev'; cell.innerHTML='';
      if(po.status==='EXECUTED' && !show){ cell.innerHTML='<span class="lv2-pill lv2-pill-neutral">—</span>'; return; }
      if(unavailable){ cell.innerHTML='<span class="lv2-pill lv2-pill-bad lv2-lev-na" title="Indisponível">Indisponível</span>'; return; }
      if(!show || lev==null || !Number.isFinite(lev)) return;
      var cls=lev>5?'lv2-pill-bad':(lev>3?'lv2-pill-warn':'lv2-pill-ok');
      var over=r.ok && Number.isFinite(r.input.leverage) && lev > r.input.leverage + 1e-9;
      if(over) cls='lv2-pill-bad';
      var levTxt=lev.toFixed(2).replace('.',',')+'x';
      var label=levTxt;
      var title=po.status==='EXECUTED'?' title="Alavancagem atual consolidada das ordens compradas'+(over?'. Excede o limite':'')+'"':(over?' title="Excede o limite"':'');
      cell.innerHTML='<span class="lv2-pill '+cls+'"'+title+'>'+label+'</span>';
    });
  }
  /* Executa automaticamente as ordens pendentes já atingidas, em sequência,
     respeitando margem e liquidação. Persiste só quando algo é convertido. */
  function executeReached(){
    if(!root||!quoteValid()||!Number.isFinite(livePrice)||livePrice<=0)return;
    var engine=host.LeverageSimulatorV2Engine;
    if(!engine||typeof engine.fills!=='function')return;
    state.currentPrice=livePrice;
    var out=engine.fills(state,livePrice);
    if(!out||!out.filled||!out.filled.length)return;
    var label=state.side==='SHORT'?'VENDIDA':'COMPRADA';
    var nums=out.filled.map(orderNumber).filter(Boolean);
    out.filled.forEach(function(id){var o=state.orders.find(function(x){return x.id===id;});if(o)o.status='EXECUTED';});
    ensureSeq(state.orders); state.orders=sortOrders(state.orders,state.side);
    feedback=(nums.length>1?'Ordens '+nums.slice(0,-1).join(', ')+' e '+nums[nums.length-1]:'Ordem '+(nums[0]||''))+(nums.length>1?' convertidas em ':' convertida em ')+label+' automaticamente.';
    persist();
  }
  function render(rebuild) {
    if (!root) return;
    executeReached();
    ensureSeq(state.orders); state.orders=sortOrders(state.orders,state.side);
    var r=model(), price=state.currentPrice, executed=state.orders.filter(function(o){return o.status==='EXECUTED';}), pending=state.orders.filter(function(o){return o.status!=='EXECUTED';});
    var pct=function(v){return v==null?'—':Math.abs(v).toFixed(2).replace('.',',')+'%';};
    var orderTotal=sum(state.orders,function(o){return o.value>0?o.value:0;}), execValue=sum(executed,function(o){return o.value>0?o.value:0;});
    var lastExecId=null; for(var ei=state.orders.length-1;ei>=0;ei--){ if(state.orders[ei].status==='EXECUTED'){ lastExecId=state.orders[ei].id; break; } }
    function levDisplay(o){
      var info=r.ok && r.orderLeverages ? r.orderLeverages[o.id] : null;
      var lev=null, unavailable=false, show=false;
      if(o.status==='EXECUTED'){ show=(o.id===lastExecId); lev=r.ok?r.currentLeverage:null; }
      else {
        if(info && info.status==='UNAVAILABLE') unavailable=true;
        else if(info && info.status==='OK') { lev=info.leverage; show=true; }
        else { unavailable=!!(r && r.issue); show=true; }
        // Pendente: mostrar na própria linha (acumulada após execução hipotética)
      }
      if(o.status!=='EXECUTED' && (o.price<=0 || o.value<=0)) { show=false; unavailable=false; }
      if(o.status==='EXECUTED' && !show) return '<td class="lv2-lev"><span class="lv2-pill lv2-pill-neutral">—</span></td>';
      if(unavailable) return '<td class="lv2-lev"><span class="lv2-pill lv2-pill-bad lv2-lev-na" title="Indisponível">Indisponível</span></td>';
      if(!show || lev==null || !Number.isFinite(lev)) return '<td class="lv2-lev"></td>';
      var cls='lv2-pill-ok';
      if(lev>5) cls='lv2-pill-bad'; else if(lev>3) cls='lv2-pill-warn';
      var over=r.ok && Number.isFinite(r.input.leverage) && lev > r.input.leverage + 1e-9;
      if(over) cls='lv2-pill-bad';
      var title=o.status==='EXECUTED'?'Alavancagem atual consolidada das ordens compradas'+(over?'. Excede o limite':''):(over?'Excede o limite':'');
      var levTxt=lev.toFixed(2).replace('.',',')+'x';
      var label=levTxt;
      return '<td class="lv2-lev"><span class="lv2-pill '+cls+'"'+(title?' title="'+title+'"':'')+'>'+label+'</span></td>';
    }
    var rows=state.orders.map(function(o,i){var label=o.status==='EXECUTED'?(state.side==='SHORT'?'VENDIDA':'COMPRADA'):'PENDENTE'; return '<tr data-id="'+esc(o.id)+'" data-status="'+o.status+'"><td>'+String(i+1).padStart(2,'0')+'</td><td><input data-f="price" value="'+esc(o.price)+'" inputmode="decimal" aria-label="Preço da ordem '+(i+1)+'"></td><td><input data-f="value" value="'+esc(o.value)+'" inputmode="decimal" aria-label="Valor da ordem '+(i+1)+'"></td>'+levDisplay(o)+'<td><select class="lv2-status" data-f="status" aria-label="Status da ordem '+(i+1)+'"><option value="EXECUTED" '+(o.status==='EXECUTED'?'selected':'')+'>'+label.replace('PENDENTE',state.side==='SHORT'?'VENDIDA':'COMPRADA')+'</option><option value="PENDING" '+(o.status!=='EXECUTED'?'selected':'')+'>PENDENTE</option></select></td><td><button class="lv2-delete" type="button" aria-label="Excluir ordem"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-9 0 1 14h10l1-14M10 11v6m4-6v6"/></svg></button></td></tr>';}).join('');
    var liq=r.ok?r.projectedLiquidation:null, distance=r.ok?r.liquidationDistancePct:null;
    var guest=!activeOwner;
    var fbMsg=[feedback,cloudNotice].filter(Boolean).join(' ');
    var fbClass='lv2-feedback'+(guest&&!feedback&&cloudNotice===GUEST_NOTICE?' lv2-feedback-guest':'');
    var changeValid=Number.isFinite(liveChangePct), changeTone=changeValid?(liveChangePct>0?'is-up':(liveChangePct<0?'is-down':'')):'';
    var changeText=changeValid?(liveChangePct>0?'▲ +':(liveChangePct<0?'▼ ':'● '))+Math.abs(liveChangePct).toFixed(2).replace('.',',')+'% (24h)':'—';
    var quoteStatus=quoteValid()?'Ao vivo':(livePrice?'Cotação desatualizada':'Aguardando cotação');
    var html='<section class="lv2-shell" aria-labelledby="lv2-title">'+
      '<header class="lv2-header"><div><p>BITCOIN · GESTÃO DE RISCO</p><h2 id="lv2-title">Simulador de Alavancagem 2.0</h2></div><div class="lv2-market" aria-label="Cotação do Bitcoin"><span class="lv2-market-icon" aria-hidden="true"><svg viewBox="0 0 64 64" focusable="false"><text x="32" y="47" text-anchor="middle" font-family="Arial, sans-serif" font-size="50" font-weight="700" fill="#fff" transform="rotate(-14 32 32)">₿</text></svg></span><div class="lv2-market-data"><span class="lv2-market-symbol">BTC</span><strong>'+money(price)+'</strong><div class="lv2-market-meta"><small class="'+(quoteValid()?'is-live':'')+'">● '+quoteStatus+'</small><small class="lv2-market-change '+changeTone+'">'+changeText+'</small></div></div></div></header>'+
      '<section class="lv2-panel lv2-config"><div class="lv2-section-title"><b><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16M8 5v4m8-4v4m-8 6v4m8-4v4"/></svg></b><div><h3>Configuração da operação</h3><span>Preencha os dados da sua operação</span></div></div><label>Depósito na corretora<input data-top="deposit" value="'+esc(state.deposit)+'" inputmode="decimal"></label><label>Limite de alavancagem<input data-top="leverage" class="'+(state.leverage>3?'lv2-lev-warn':'')+'" value="'+esc(state.leverage)+'x" inputmode="decimal"></label><label>Direção<select data-top="side"><option value="LONG" '+(state.side==='LONG'?'selected':'')+'>LONG - Compra</option><option value="SHORT" '+(state.side==='SHORT'?'selected':'')+'>SHORT - Venda</option></select></label></section>'+ 
      '<section class="lv2-panel lv2-orders"><div class="lv2-orders-head"><h3><svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Zm-6 9v4l6 3 6-3v-4M6 17v3l6 3 6-3v-3"/></svg>Minhas ordens</h3><div><em>'+executed.length+' '+(state.side==='SHORT'?'vendida':'comprada')+(executed.length===1?'':'s')+'</em><strong>'+pending.length+' pendente'+(pending.length===1?'':'s')+'</strong></div></div><div class="lv2-progress"'+(orderTotal?'':' data-empty="true"')+'><i style="width:'+(orderTotal?execValue/orderTotal*100:0)+'%"></i></div><div class="lv2-table-wrap"><table><thead><tr><th>Nº</th><th>Preço de entrada</th><th>Valor da ordem</th><th class="lv2-col-lev" title="Cálculo: valor de mercado da posição ÷ patrimônio no preço avaliado.&#10;Executadas: alavancagem atual consolidada exibida na última linha comprada.&#10;Pendentes: alavancagem acumulada após execução hipotética, na sequência por preço (LONG decrescente, SHORT crescente).&#10;&#10;Cores:&#10;Branco: até 3x.&#10;Amarelo: acima de 3x até 5x.&#10;Vermelho: acima de 5x.&#10;Vermelho com alerta “Excede o limite” quando ultrapassar o limite configurado.">Alavancagem</th><th>Status</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div><button class="lv2-add" type="button">＋ Adicionar ordem programada</button><p class="'+fbClass+'" role="status">'+esc(fbMsg)+'</p></section>'+
      '<section class="lv2-panel lv2-results"><div class="lv2-result-title"><h3><svg viewBox="0 0 24 24"><path d="M5 20V10m7 10V4m7 16v-7"/></svg>Resultado da simulação</h3><span>Cenário da sua posição com alavancagem</span></div>'+warnings(r)+'<div class="lv2-cards">'+
      card('Patrimônio atual',r.ok?money(r.equity):'—','lv2-bg-neutral')+
      card('P&L atual',r.ok?money(r.currentPnl):'—', !r.ok?'lv2-bg-neutral':(r.currentPnl<0?'lv2-bg-bad':(r.currentPnl>0?'lv2-bg-good':'lv2-bg-neutral')))+
      card('Posição '+(state.side==='SHORT'?'vendida':'comprada'),r.ok?money(r.current.value):'—','lv2-bg-good')+
      (function(){
        var cls='lv2-bg-neutral', val='—', sub='';
        var breached = !!(r && r.issue && (r.issue.reason==='CURRENT_LIQUIDATION' || r.issue.reason==='LIQUIDATION'));
        var noPositiveLiq = !!(r && r.ok && r.validProjected && r.projectedLiquidation == null);
        var marginInfeasible = !!(r && r.ok && r.issue && r.issue.reason==='MARGIN');
        if(r.ok && liq!=null && liq>0){
          cls='focus lv2-bg-bad'; val=money(liq);
          sub=pct(distance)+' '+(state.side==='SHORT'?'acima':'abaixo')+' da cotação atual';
          if(breached) sub='ALERTA CRÍTICO: '+sub;
        } else if(noPositiveLiq){
          cls='focus lv2-bg-good'; val='Inexistente';
        } else if(marginInfeasible){
          cls='focus lv2-bg-bad'; val='Indisponível';
        } else if(breached){
          cls='focus lv2-bg-bad'; val=r.ok?money(r.currentLiquidation):'—';
        } else if(r.ok){
          cls='lv2-bg-neutral'; val='—';
        }
        return card('Liquidação projetada',val,cls+' lv2-liquidation',sub);
      })()+
      card('Ordens pendentes',r.ok?money(sum(r.pending,function(o){return o.value;})):'—','lv2-bg-warn')+
      card('Posição projetada',r.ok?money(r.projected.value):'—', !r.ok?'lv2-bg-neutral':(r.projected.value>r.capacity?'lv2-bg-bad':'lv2-bg-blue'))+
      card('Capacidade máxima',r.ok?money(r.capacity):'—','lv2-bg-neutral')+
      card('Preço médio projetado',r.ok?money(r.projected.average):'—', (!r.ok?'lv2-bg-neutral':(!r.validProjected?'focus lv2-bg-warn':'focus lv2-bg-blue')), (!r.ok||r.validProjected?'':'Projeção teórica'))+
      '</div><p class="lv2-note">Liquidação teórica: MMR '+((state.mmr||0)*100).toLocaleString('pt-BR',{maximumFractionDigits:4})+'%; custos '+money(state.costs||0)+'. Não reproduz a liquidação efetiva de corretoras.</p></section>'+ thermometer(r)+'</section>';
    if(rebuild || !root.querySelector('.lv2-shell')) { root.innerHTML=html; formatInputs(); bind(); }
    else {
      // Nenhum input/select é substituído pelos ticks ou pelo recálculo.
      var tmp=document.createElement('template'); tmp.innerHTML=html;
      ['.lv2-market','.lv2-orders-head','.lv2-progress','.lv2-feedback','.lv2-results','.lv2-thermo'].forEach(function(sel){var old=root.querySelector(sel), next=tmp.content.querySelector(sel);if(old&&next)old.replaceWith(next);});
      var fb=root.querySelector('.lv2-feedback'); if(fb){fb.className=fbClass;fb.textContent=fbMsg;}
      var lev=root.querySelector('[data-top="leverage"]'); if(lev) lev.classList.toggle('lv2-lev-warn', Number(state.leverage)>3);
      previewLev();
      root.querySelectorAll('tbody tr').forEach(function(tr){var o=state.orders.find(function(x){return x.id===tr.dataset.id;});if(o)tr.dataset.status=o.status;});
    }
    root.querySelectorAll('tbody tr').forEach(function(tr){var o=state.orders.find(function(x){return x.id===tr.dataset.id;});if(!o)return;tr.dataset.status=o.status;var sel=tr.querySelector('[data-f="status"]');if(sel){sel.value=o.status;var opt=sel.querySelector('option[value="EXECUTED"]');if(opt)opt.textContent=state.side==='SHORT'?'VENDIDA':'COMPRADA';}var bad=o.status==='PENDING'&&o.price>0&&wrongSide(o.price,state.side);tr.classList.toggle('lv2-reached',bad);if(sel)sel.title=bad?'Ordem atingida, mas sem margem disponível para execução automática.':'';});
    layoutMarkers();
  }
  function warnings(r) {
    var out=[];
    if(!r.ok) out.push(r.errors.join(' '));
    else {
      if(r.issue){var n=orderNumber(r.issue.orderId), msg;
        if(r.issue.reason==='PRICE_REACHED')msg='Ordem '+n+' já atingida pela cotação, mas a execução automática foi bloqueada por margem ou risco de liquidação. Ajuste valor, depósito ou preço. Grade projetada indisponível.';
        else if(r.issue.reason==='CURRENT_LIQUIDATION')msg='POSSÍVEL LIQUIDAÇÃO da posição atual. Grade projetada indisponível.';
        else msg=(r.issue.reason==='LIQUIDATION'?'Possível liquidação':'Margem insuficiente')+(n?' antes da execução da ordem '+n:'.')+' Grade projetada indisponível.';
        out.push(msg);
      }
      if(r.drafts.length)out.push('Preencha preço e valor das novas ordens. Posição atual preservada; projeção incompleta.');
      if(r.equity<=0&&!r.issue)out.push('POSSÍVEL LIQUIDAÇÃO');
    }
    return out.map(function(msg){return '<div class="lv2-warning">'+esc(msg)+'</div>';}).join('');
  }
  function sum(a, fn){return a.reduce(function(n,x){return n+fn(x);},0);}
  function formatInputs(){ if(!root)return; var f=new Intl.NumberFormat('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}); var d=root.querySelector('[data-top="deposit"]'); if(d)d.value=f.format(state.deposit); root.querySelectorAll('tbody tr').forEach(function(row){var o=state.orders.filter(function(x){return x.id===row.dataset.id;})[0];if(!o)return;var p=row.querySelector('[data-f="price"]'),v=row.querySelector('[data-f="value"]');if(p)p.value=f.format(o.price);if(v)v.value=f.format(o.value);}); }
  function layoutMarkers(){
    var scale=root&&root.querySelector('.lv2-scale'); if(!scale||!scale.clientWidth)return;
    var markers=Array.from(scale.querySelectorAll('.lv2-marker')), w=scale.clientWidth;
    if(!markers.length)return;
    var items=markers.map(function(el){
      var width=el.offsetWidth, h=el.offsetHeight;
      var anchor=Number(el.dataset.pos)*w/100;
      var price=Number(el.dataset.price); if(!Number.isFinite(price)) price=Number(el.dataset.pos);
      var cls=el.className||'';
      var pri = /(^|\s)liq(\s|$)/.test(cls)?0 : /(^|\s)now(\s|$)/.test(cls)?1 : 2;
      var center=Math.max(width/2, Math.min(w-width/2, anchor));
      return {el:el,width:width,h:h,anchor:anchor,price:price,pri:pri,center:center,level:-1};
    });
    // Prioridade: liquidação e preço atual primeiro. Níveis uniformes, começando em 0.
    items.sort(function(a,b){return a.pri-b.pri || b.price-a.price;});
    var gapX=6, gapY=6, topPad=4;
    var levelH=0;
    for(var i=0;i<items.length;i++) levelH=Math.max(levelH, items[i].h);
    var step=levelH+gapY;
    var levels=[];
    function boxFor(it, center){ return {L:center-it.width/2, R:center+it.width/2}; }
    function overlapsAt(it, level, center){
      var b=boxFor(it,center);
      if(b.L<0 || b.R>w) return true;
      for(var lv=0; lv<levels.length; lv++){
        var arr=levels[lv];
        for(var j=0;j<arr.length;j++){
          var p=arr[j], pb=boxFor(p,p.center);
          if(lv===level){ if(b.L < pb.R+gapX && b.R+gapX > pb.L) return true; }
          if(lv < level && p.anchor >= b.L-1 && p.anchor <= b.R+1) return true;
          if(level < lv && it.anchor >= pb.L-1 && it.anchor <= pb.R+1) return true;
        }
      }
      return false;
    }
    function candidates(it){
      var opts=[it.anchor, it.anchor+it.width/2-10, it.anchor-it.width/2+10];
      var out=[], seen={};
      for(var i=0;i<opts.length;i++){
        var c=Math.max(it.width/2, Math.min(w-it.width/2, opts[i]));
        var k=Math.round(c);
        if(seen[k]) continue; seen[k]=1; out.push(c);
      }
      return out;
    }
    for(var i=0;i<items.length;i++){
      var it=items[i], placed=false;
      var cs=candidates(it);
      for(var lv=0; lv<levels.length && !placed; lv++){
        for(var c=0;c<cs.length;c++){
          if(!overlapsAt(it,lv,cs[c])){ it.level=lv; it.center=cs[c]; levels[lv].push(it); placed=true; break; }
        }
      }
      if(!placed){
        var lv=levels.length; levels.push([]);
        for(var c=0;c<cs.length;c++){
          if(!overlapsAt(it,lv,cs[c])){ it.level=lv; it.center=cs[c]; levels[lv].push(it); placed=true; break; }
        }
        if(!placed){ it.level=lv; it.center=cs[0]; levels[lv].push(it); }
      }
    }
    // Altura por níveis efetivamente utilizados.
    var used=levels.length;
    var bottom=topPad;
    for(var lv=0; lv<levels.length; lv++){
      var lh=0; for(var j=0;j<levels[lv].length;j++) lh=Math.max(lh, levels[lv][j].h);
      bottom=Math.max(bottom, topPad + lv*step + lh);
    }
    var bar=bottom+10;
    if(bar<30) bar=30;
    scale.style.setProperty('--bar-y',bar+'px');
    scale.style.height=(bar+23)+'px';
    for(var lv=0; lv<levels.length; lv++){
      for(var j=0;j<levels[lv].length;j++){
        var it=levels[lv][j];
        var top=topPad + lv*step;
        it.el.style.left=it.center+'px';
        it.el.style.top=top+'px';
        it.el.style.setProperty('--anchor',(it.anchor-it.center+it.width/2)+'px');
        it.el.style.setProperty('--line',Math.max(0,bar-top-it.h)+'px');
      }
    }
  }
  function card(label,value,cls,sub){return '<article class="lv2-card '+cls+'"><span>'+label+'</span><b>'+value+'</b>'+(sub?'<small>'+sub+'</small>':'')+'</article>';}
  function thermometer(r){
    var pts=[], liq=r.ok?r.projectedLiquidation:null;
    if(liq>0)pts.push({p:liq,t:'Liquidação',c:'liq'});
    if(state.currentPrice>0)pts.push({p:state.currentPrice,t:'Preço atual',c:'now'});
    state.orders.forEach(function(o,i){if(o.price>0&&o.value>0)pts.push({p:o.price,t:String(i+1).padStart(2,'0'),c:o.status==='EXECUTED'?'done':'wait'});});
    var prices=pts.map(function(x){return x.p;});if(!prices.length)prices=[0,1];var lo=Math.min.apply(null,prices),hi=Math.max.apply(null,prices),pad=Math.max((hi-lo)*.09,1);lo-=pad;hi+=pad;
    var markers=pts.map(function(x){var pos=(x.p-lo)/(hi-lo)*100;return '<span class="lv2-marker '+x.c+'" data-pos="'+pos+'" data-price="'+x.p+'" style="left:'+pos+'%"><b>'+x.t+'</b><small>'+money(x.p)+'</small></span>';}).join('');
    var safe=r.ok&&r.validProjected&&r.liquidationDistancePct!=null&&r.liquidationDistancePct>=0;
    var dist=safe?r.liquidationDistancePct.toFixed(2).replace('.',',')+'%':'';
    return '<section class="lv2-panel lv2-thermo"><h3><svg viewBox="0 0 24 24"><path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a5 5 0 1 1-4 0Z"/><path d="M12 17v-5"/></svg>Termômetro de liquidação</h3><span>Distância da cotação atual até o preço de liquidação projetada</span><div class="lv2-scale '+(state.side==='SHORT'?'lv2-short':'')+'">'+markers+'<i></i></div><div class="lv2-thermo-foot">'+(safe?'<span>Distância até a liquidação: <b>'+dist+'</b> ('+money((state.side==='SHORT'?1:-1)*r.liquidationDistanceUsd)+')</span><strong>Margem de segurança: '+dist+'</strong>':'Margem de segurança indisponível para a grade projetada.')+'</div></section>';
  }
  function bind(){
    function reject(msg){feedback=msg;render(false);}
    function numeric(el,fn){el.addEventListener('input',function(){revision++;});el.addEventListener('change',fn);el.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();el.blur();}});}
    root.querySelectorAll('[data-top]').forEach(function(el){var k=el.dataset.top;var change=function(){
      if(k==='side'){state.side=el.value;ensureSeq(state.orders);state.orders=sortOrders(state.orders,state.side);}
      else {var v=num(el.value.replace(/x$/i,''));if(!Number.isFinite(v)||(k==='deposit'?v<=0:v<1)){el.value=k==='deposit'?fmt(state[k]):state[k]+'x';reject('Informe um '+(k==='deposit'?'depósito positivo.':'limite de alavancagem de pelo menos 1x.'));return;}state[k]=v;el.value=k==='deposit'?fmt(v):v+'x';if(k==='leverage')el.classList.toggle('lv2-lev-warn',v>3);}
      feedback='';persist();render(true);
    };if(k==='side')el.addEventListener('change',change);else{ if(k==='leverage') el.addEventListener('input',function(){ var v=num(el.value.replace(/x$/i,'')); el.classList.toggle('lv2-lev-warn', Number.isFinite(v)&&v>3); }); numeric(el,change); }});
    root.querySelectorAll('tbody tr').forEach(function(tr){var o=state.orders.find(function(x){return x.id===tr.dataset.id;});tr.querySelectorAll('[data-f]').forEach(function(el){var f=el.dataset.f;var apply=function(){
      var v=f==='status'?el.value:num(el.value), next=Object.assign({},o);next[f]=v;
      if(f!=='status'&&(!Number.isFinite(v)||v<0||(next.status==='EXECUTED'&&v===0))){el.value=fmt(o[f]);reject('Informe um '+(f==='price'?'preço':'valor')+' válido. Ordem executada exige preço e valor positivos.');return;}
      if(f==='status'&&v==='EXECUTED'&&(!(o.price>0)||!(o.value>0))){el.value=o.status;reject('Preencha preço e valor antes de marcar a ordem como executada.');return;}
      o[f]=v;if(f!=='status')el.value=fmt(v);ensureSeq(state.orders);state.orders=sortOrders(state.orders,state.side);feedback='';persist();render(true);
    };if(f==='status')el.addEventListener('change',apply);else { numeric(el,apply); el.addEventListener('input', previewLev); }});tr.querySelector('.lv2-delete').addEventListener('click',function(){state.orders=state.orders.filter(function(x){return x!==o;});feedback='';persist();render(true);});});
    root.querySelector('.lv2-add').addEventListener('click',function(){var p=quoteValid()?(state.side==='SHORT'?Math.ceil(livePrice*1.01*100)/100:Math.floor(livePrice*.99*100)/100):0;var maxSeq=0; state.orders.forEach(function(o){var s=Number(o.seq); if(Number.isFinite(s)&&s>maxSeq) maxSeq=s;});
      var newId=host.crypto&&host.crypto.randomUUID?host.crypto.randomUUID():String(Date.now())+'-'+Math.random().toString(36).slice(2);
      state.orders.push({id:newId,price:p,value:0,status:'PENDING',seq:maxSeq+1});ensureSeq(state.orders);state.orders=sortOrders(state.orders,state.side);feedback='';persist();render(true);var row=root.querySelector('tr[data-id="'+newId+'"]');var last=row?row.querySelector('[data-f="value"]'):null;if(last){last.focus();last.select();}});
  }
  function onTick(ev){var d=ev&&ev.detail,symbol=String(d&&d.symbol||'').toUpperCase().replace(/USDT$/,'');var p=Number(d&&d.price),rawChange=d&&d.changePct,change=typeof rawChange==='number'?rawChange:NaN;if(symbol==='BTC'&&Number.isFinite(p)&&p>0){livePrice=p;if(Number.isFinite(change))liveChangePct=change;state.currentPrice=p;lastTickAt=Date.now();render(false);}}
  function pullCloud(uid,gen){
    if(!uid)return;var rev=revision;
    function active(){return gen===generation&&uid===owner();}
    function finish(message){if(!active())return;cloudNotice=message||'';render(false);}
    function archive(local){if(local)writeLocal(uid+'_backup_'+Date.now(),local);}
    database().then(function(db){if(!active())return;if(!db)throw new Error('Banco indisponível');return db.ref('users/'+uid+'/panels/'+CLOUD).once('value').then(function(snap){
      if(!active())return;var row=snap&&snap.val&&snap.val(),local=readLocal(uid);
      if(revision!==rev){finish('Alterações locais preservadas. Recarregue para conferir a sincronização com a nuvem.');return;}
      if(row&&valid(row.params)){
        var incoming=row.params;incoming.updatedAt=row.updatedAt||incoming.updatedAt||null;delete incoming.cloudUnverified;
        if(!local||local.cloudUnverified||!local.updatedAt||String(incoming.updatedAt||'')>String(local.updatedAt)){
          if(local&&local.cloudUnverified)archive(local);applyState(incoming);writeLocal(uid,snapshot());render(true);
        }
        cloudReady=true;finish('');return;
      }
      if(row){finish('Registro da nuvem incompatível. Dados locais preservados; sincronização suspensa.');return;}
      if(!local||local.cloudUnverified)return db.ref('users/'+uid+'/panels/sim').once('value').then(function(s){
        if(!active())return;if(revision!==rev){finish('Alterações locais preservadas. Recarregue para conferir a sincronização com a nuvem.');return;}
        var old=s&&s.val&&s.val(),m=migrate(old);if(m){if(local&&local.cloudUnverified)archive(local);m.updatedAt=old.updatedAt||null;applyState(m);writeLocal(uid,snapshot());render(true);}
        cloudReady=true;finish('');
      });
      cloudReady=true;finish('');
    });}).catch(function(){finish('Nuvem indisponível. Alterações ficam neste navegador.');});
  }
  function switchOwner(){var uid=owner();if(uid===activeOwner)return;activeOwner=uid;generation++;revision=0;feedback='';cloudReady=false;cloudNotice=uid?'Sincronizando dados da conta…':GUEST_NOTICE;load(uid);render(true);if(uid)pullCloud(uid,generation);}
  function init(){root=document.getElementById(ROOT);if(!root||!host.LeverageSimulatorV2Engine||host.BI_LEVERAGE_SIM_V2_ENABLED===false)return;switchOwner();host.addEventListener('estudebitcoin:ticker-price',onTick);host.addEventListener('estudebitcoin:auth-change',switchOwner);if(host.ResizeObserver)new host.ResizeObserver(layoutMarkers).observe(root);else host.addEventListener('resize',layoutMarkers);host.setInterval(function(){if(state.currentPrice&&!quoteValid()){state.currentPrice=null;render(false);}},1000);}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})(window);
