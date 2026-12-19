/* Salon Vine — salon owner & staff portal (client).
   URL scheme: /p/<slug>, /p/<slug>/welcome?invite=..&email=.., /p/<slug>/reset?code=..&email=..

   Design ported from Zack's 11 Aug owner-portal prototype. Every screen here
   is backed by a real endpoint — the prototype's Calendar, Clients, Reports,
   Inventory and Marketing screens are deliberately NOT shipped, because no
   backend exists for them and a tab that looks finished but does nothing is
   worse than no tab at all. */
(function () {
  'use strict';

  function $(id){ return document.getElementById(id); }
  function show(el,on){ if(el) el.classList.toggle('hidden', !on); }
  function esc(s){ return String(s==null?'':s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function money(n){ return '$'+Number(n||0).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0}); }
  function centsFmt(c){ return '$'+(Number(c||0)/100).toFixed(2); }
  function initials(n){ return String(n||'?').trim().split(/\s+/).slice(0,2)
    .map(function(w){return w[0];}).join('').toUpperCase(); }
  function msg(id,text,ok){
    var m=$(id); if(!m) return;
    m.textContent=text; m.className='msg '+(ok?'ok':'err'); m.style.display='block';
  }
  function hideMsg(id){ var m=$(id); if(m) m.style.display='none'; }

  function toast(text,kind){
    var d=document.createElement('div');
    d.className='toast '+(kind||'');
    d.innerHTML='<span>'+(kind==='ok'?'✓':kind==='err'?'⚠':'ℹ')+'</span><span>'+esc(text)+'</span>';
    $('toasts').appendChild(d);
    setTimeout(function(){ d.style.opacity='0'; d.style.transition='opacity .3s';
      setTimeout(function(){ d.remove(); },320); },2600);
  }
  function openModal(html){ $('modal').innerHTML=html; $('scrim').classList.add('open'); }
  function closeModal(){ $('scrim').classList.remove('open'); }
  window.closeModal=closeModal;
  $('scrim').addEventListener('click',function(e){ if(e.target===this) closeModal(); });

  /* ---------------- slug + view from URL ---------------- */
  var qs = new URLSearchParams(location.search);
  var slug=null, view=null, pm=location.pathname.match(/^\/p\/([^\/]+)(?:\/(welcome|reset))?\/?$/);
  if(pm){ slug=pm[1]; view=pm[2]||null; }
  if(!slug) slug=qs.get('s');
  if(!view) view=qs.get('view');
  slug=(slug||'').trim().toLowerCase();
  if(!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) slug=null;

  var inviteCode=qs.get('invite')||'', resetCode=qs.get('code')||'', urlEmail=qs.get('email')||'';

  var me=null;
  var S={ salon:{name:'Salon Vine',accent:'',plan:'',url:''},
          bookings:[], team:null, seats:null, pay:null, billing:null, cfg:null, extra:null,
          sales:undefined, salesMore:false,
          route:'today', tab:'upcoming' };

  /* Back from Stripe onboarding. A stylist starts hers from the Checkout
     tab, so put her back on it instead of Today — otherwise finishing at
     Stripe looks like it did nothing. */
  if(qs.get('to')==='checkout') S.route='checkout';

  /* ---------------- API ---------------- */
  function api(path,method,body){
    return fetch('/api/'+path,{
      method:method||'GET',
      headers:{'Content-Type':'application/json'},
      body: body?JSON.stringify(body):undefined,
      credentials:'same-origin',
      cache:'no-store'
    }).then(function(r){
      return r.json().catch(function(){return {};}).then(function(j){ return {status:r.status,data:j}; });
    }).catch(function(){
      return {status:0,data:{error:'No connection — check your signal and try again.'}};
    });
  }

  /* ---------------- theming ---------------- */
  function darken(hex,amt){
    var m2=String(hex).match(/^#([0-9a-f]{6})$/i); if(!m2) return hex;
    var n=parseInt(m2[1],16);
    var r=Math.max(0,(n>>16&255)-amt), g=Math.max(0,(n>>8&255)-amt), b=Math.max(0,(n&255)-amt);
    return '#'+((1<<24)+(r<<16)+(g<<8)+b).toString(16).slice(1);
  }
  function applySalon(cfg){
    if(!cfg) return;
    S.cfg=cfg;
    S.salon.name=cfg.name||slug;
    S.salon.url='https://salonvine.com/s/'+slug;
    document.title=S.salon.name+' — Portal';
    $('authName').textContent=S.salon.name;
    $('authMark').textContent=(S.salon.name[0]||'S').toUpperCase();
    $('brandName').textContent=S.salon.name;
    $('brandMark').textContent=(S.salon.name[0]||'S').toUpperCase();
    var lt=$('loginTitle'); if(lt) lt.textContent='Sign in';
    var wt=$('welcomeTitle'); if(wt) wt.textContent='Welcome to '+S.salon.name;
    if(/^#[0-9a-f]{6}$/i.test(cfg.accent||'')){
      document.documentElement.style.setProperty('--accent',cfg.accent);
      document.documentElement.style.setProperty('--accent-dark',darken(cfg.accent,26));
      var tc=document.querySelector('meta[name="theme-color"]');
      if(tc) tc.setAttribute('content',cfg.accent);
    }
    var link=document.createElement('link');
    link.rel='manifest'; link.href='/api/manifest?slug='+encodeURIComponent(slug);
    document.head.appendChild(link);
  }

  /* ---------------- screens (all backed by real endpoints) ---------------- */
  var SCREENS={
    today   :{t:'Today',      ic:'☀', grp:'Run the day'},
    calendar:{t:'Calendar',   ic:'▦', grp:'Run the day'},
    availability:{t:'My profile', ic:'◐', grp:'Run the day'},
    checkout:{t:'Checkout',   ic:'$', grp:'Run the day'},
    payments:{t:'Payments',   ic:'⇄', grp:'Money',       admin:true},
    insights:{t:'Insights',   ic:'◔', grp:'Money',       admin:true},
    billing :{t:'My plan',    ic:'⚑', grp:'Money',       admin:true, hidden:true},
    account :{t:'Account',    ic:'⚙', grp:'Money',       admin:true},
    staff   :{t:'Staff',      ic:'⚬', grp:'My business', admin:true},
    clients :{t:'Clients',    ic:'☺', grp:'My business', admin:true},
    import  :{t:'Import data', ic:'⇪', grp:'My business'},
    inventory:{t:'Inventory', ic:'◫', grp:'My business', admin:true},
    services:{t:'Services',   ic:'✂', grp:'My business', admin:true},
    site    :{t:'My website', ic:'⌂', grp:'My business', admin:true}
  };
  var BOT=['today','calendar','checkout','more'];

  function screenLabel(k,s){ return (k==='availability' && me && me.role==='admin') ? 'Hours & team' : s.t; }
  function visible(k){ if(k==='payments') return !!(me && (me.role==='admin' || me.independent)); return !(SCREENS[k].admin && !(me && me.role==='admin')); }
  function listed(k){ return visible(k) && !SCREENS[k].hidden; }

  function buildNav(){
    var groups={}, order=[];
    Object.keys(SCREENS).forEach(function(k){
      if(!listed(k)) return;
      var g=SCREENS[k].grp;
      if(!groups[g]){ groups[g]=[]; order.push(g); }
      groups[g].push(k);
    });
    var h='';
    order.forEach(function(g){
      h+='<div class="navsec">'+esc(g)+'</div>';
      groups[g].forEach(function(k){
        var s=SCREENS[k];
        var n = k==='calendar' ? S.bookings.filter(function(b){return String(b.status||'new').toLowerCase()==='new';}).length : 0;
        h+='<button class="navitem" data-r="'+k+'" '+(S.route===k?'aria-current="page"':'')+'>'
         + '<span class="ic">'+s.ic+'</span><span>'+esc(screenLabel(k,s))+'</span>'
         + (n?'<span class="cnt">'+n+'</span>':'')
         + '</button>';
      });
    });
    $('navMain').innerHTML=h;

    var b='';
    BOT.forEach(function(k){
      if(k==='more'){ b+='<button data-r="more"><span class="ic">⋯</span><span>More</span></button>'; return; }
      if(!visible(k)) return;
      var s=SCREENS[k];
      b+='<button data-r="'+k+'" '+(S.route===k?'aria-current="page"':'')+'><span class="ic">'+s.ic+'</span><span>'+esc(screenLabel(k,s))+'</span></button>';
    });
    $('navBot').innerHTML=b;
  }

  document.addEventListener('click',function(e){
    var t=e.target.closest && e.target.closest('[data-r]'); if(!t) return;
    var r=t.getAttribute('data-r');
    if(r==='more') return showMore();
    if(r==='import'){ closeModal(); window.location.href='/import.html'; return; }
    go(r);
  });
  function showMore(){
    var h='<h3>Everything else</h3><p class="msub">Jump to any part of your portal.</p><div class="sheetnav">';
    Object.keys(SCREENS).forEach(function(k){
      if(BOT.indexOf(k)!==-1 || !listed(k)) return;
      h+='<button data-r="'+k+'" onclick="closeModal()"><span class="ic">'+SCREENS[k].ic+'</span><span>'+esc(screenLabel(k,SCREENS[k]))+'</span></button>';
    });
    h+='</div><div class="mact"><button class="btn ghost" onclick="closeModal()">Close</button></div>';
    openModal(h);
  }
  function go(r){ if(r==='bookings'){ r='calendar'; calState().mode='list'; }
    if(r==='billing') r='account';
    if(!SCREENS[r]||!visible(r)) return; S.route=r; closeModal(); window.scrollTo(0,0);
    if(r==='availability'&&S.avail===undefined) loadAvailability();
    if(r==='staff'&&S.owners===undefined) loadOwners();
    if(r==='account'&&S.account===undefined) loadAccount();
    if(r==='payments'&&S.sales===undefined) loadSales();
    if(r==='payments') loadNoshow();
    if(r==='clients'&&S.clients===undefined) loadClients();
    if(r==='inventory'&&S.products===undefined) loadProducts();
    if(r==='insights'){ if(S.sales===undefined) loadSales(); if(S.clients===undefined) loadClients(); }
    render(); }
  window.go=go;
  window.dismissImportNudge=function(){ try{localStorage.setItem('sv_import_dismissed_'+slug,'1');}catch(e){} var n=document.getElementById('importNudge'); if(n) n.remove(); };

  function tile(l,v,d){ return '<div class="tile"><div class="lb">'+esc(l)+'</div><div class="vl">'+esc(v)+'</div><div class="dl">'+esc(d)+'</div></div>'; }
  function empty(icon,text){ return '<div class="empty"><div class="big">'+icon+'</div>'+esc(text)+'</div>'; }

  function render(){
    var s=SCREENS[S.route]||SCREENS.today;
    $('pgTitle').textContent=screenLabel(S.route,s);
    $('pgChip').innerHTML='';
    buildNav();
    /* a new owner who hasn't added a card yet sees only the takeover step */
    if(S.takeover&&S.takeover.pending){ $('pgTitle').textContent='Take over this salon'; $('view').innerHTML=takeoverView(); return; }
    $('view').innerHTML=(VIEWS[S.route]||VIEWS.today)();
    if(S.savedFlash){ var fid={sh:'shMsg',ph:'phMsg',pf:'pfMsg'}[S.savedFlash]; S.savedFlash=null; if(fid&&$(fid)) msg(fid,'Saved ✓',true); }
  }
  function takeoverView(){
    var tk=S.takeover||{};
    return '<div class="card"><h2>One step left: add your card</h2>'
      + '<p class="sub">'+esc(tk.from||'The previous owner')+' is handing <b>'+esc(tk.salonName||'this salon')+'</b> to you. SalonVine bills the owner for the subscription, so the last step is a card in your name. The moment it goes through, the salon is yours: the booking site, calendar, clients, team and menu all stay exactly as they are, and '+esc(tk.from||'the previous owner')+'\'s login closes.</p>'
      + '<p class="hint">You\'ll be taken to a secure Stripe page. Nothing is charged to the previous owner from here on.</p>'
      + '<div class="vacts"><button class="btn" onclick="takeoverPay(this)">Add my card &amp; take over</button></div><p class="msg" id="tkMsg"></p>'
      + (tk.waiting?'<p class="hint" style="margin-top:12px">Card received — finishing the handover… this takes a few seconds. <a href="#" onclick="loadTakeover(true);return false">Check again</a></p>':'')
      + '</div>';
  }
  window.takeoverPay=function(btn){
    hideMsg('tkMsg'); btn.disabled=true;
    api('ownership','POST',{slug:slug,action:'checkout'}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok&&r.data.url)) return msg('tkMsg',(r.data&&r.data.error)||'Could not open the payment page.');
      window.location.href=r.data.url;
    });
  };
  function loadTakeover(again){
    if(!(me&&me.role==='admin')) return Promise.resolve();
    return api('ownership?slug='+encodeURIComponent(slug)).then(function(r){
      var tk=(r.status===200&&r.data.ok)?r.data.takeover:null;
      S.takeover = tk && tk.pending ? { pending:true, from:tk.from, salonName:tk.salonName, waiting: S.takeover&&S.takeover.waiting } : null;
      if(again && S.takeover){ S.takeover.waiting=true; setTimeout(function(){ loadTakeover(true); }, 4000); }
      if(!S.takeover && again){ toast('The salon is yours now','ok'); loadBookings(); loadTeam(); }
      render();
    });
  }
  window.loadTakeover=loadTakeover;
  window.render=render;

  /* ---------------- views ---------------- */
  var VIEWS={};

  function bookingRow(b){
    var st=String(b.status||'new').toLowerCase();
    var cls = st==='new'?'warnc':st==='done'?'live':st==='canceled'?'critc':'neut';
    return '<button class="li" onclick="openBooking(\''+esc(b.id)+'\')">'
     + '<div class="av">'+esc(initials(b.name))+'</div>'
     + '<div class="bd"><div class="t1">'+esc(b.name||'Client')+'</div>'
     + '<div class="t2">'+esc(b.when||'Time TBD')+' · '+esc(b.service||'Appointment')
     + (b.stylist?' · '+esc(b.stylist):'')+'</div></div>'
     + (b.posPaid?'<span class="chip live">paid</span>':'')
     + '<span class="chip '+cls+'">'+esc(st)+'</span></button>';
  }

  VIEWS.today=function(){
    var news=S.bookings.filter(function(b){return String(b.status||'new').toLowerCase()==='new';});
    var open=S.bookings.filter(function(b){var s=String(b.status||'').toLowerCase();return s!=='done'&&s!=='canceled';});
    var h='';

    /* A new stylist's one-time nudge to bring their own book over. Dismissible;
       they can always get back to it from the Import data menu. */
    if(me && me.role!=='admin'){
      var impDone=false; try{ impDone=localStorage.getItem('sv_import_dismissed_'+slug)==='1'; }catch(e){}
      if(!impDone){
        h+='<div class="banner todo" id="importNudge"><span class="bi">⇪</span><div><b>New here? Bring your clients over</b>'
         + '<p>Move your client list and your own calendar from Vagaro, Square, GlossGenius, StyleSeat or Booksy — it takes a few minutes and nothing is shared with the rest of the team.</p>'
         + '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" data-r="import">Bring my clients over</button>'
         + '<button class="btn ghost sm" onclick="dismissImportNudge()">Not now</button></div></div></div>';
      }
    }

    if(S.billing && S.billing.status==='trialing'){
      h+='<div class="banner trial"><span class="bi">⚑</span><div><b>Free trial active</b>'
       + '<p>Nothing is charged until day 31. Cancel any time from My plan.</p></div></div>';
    } else if(S.billing && S.billing.status==='past_due'){
      h+='<div class="banner crit"><span class="bi">⚠</span><div><b>Payment issue — update your card</b>'
       + '<p>Your last payment did not go through. Update it to keep your site and portal running.</p></div></div>';
    } else if(me && me.role==='admin' && S.billing===null){
      h+='<div class="banner todo"><span class="bi">⚑</span><div><b>Start your 30-day free trial</b>'
       + '<p>'+esc(S.salon.name)+' is live. Add a card to start — nothing charged until day 31. <a href="#" onclick="startTrial(null);return false">Start now</a> · <a href="#" onclick="go(\'account\');return false">Have a promo code?</a></p></div></div>';
    }

    if(me && me.role==='admin' && S.pay && !S.pay.connected && S.pay.planAllows){
      h+='<div class="banner todo"><span class="bi">$</span><div><b>Deposits are not switched on</b>'
       + '<p>Turn them on so a no-show costs them instead of you. <a href="#" onclick="go(\'payments\');return false">Connect Stripe &amp; set up deposits</a></p></div></div>';
    }

    h+='<div class="tiles">'
     + tile('Open bookings',String(open.length),open.length?'Upcoming and unconfirmed':'All clear')
     + tile('Needs a reply',String(news.length),news.length?'Tap to confirm':'All caught up')
     + tile('Team',S.seats?String(S.seats.used):'—',S.seats?(S.seats.limit===null?'Unlimited seats':(S.seats.limit-S.seats.used)+' seat(s) free'):'')
     + tile('Deposits',S.pay?(S.pay.chargesEnabled?(S.pay.depositEnabled?'On':'Off'):'Setup'):'—',
            S.pay?(S.pay.connected?(S.pay.chargesEnabled?'Stripe connected':'Finish Stripe setup'):'Not switched on'):'')
     + '</div>';

    /* Go-Live setup checklist — owner only, shown until the essentials are set. */
    if(me && me.role==='admin'){
      var _cfg=S.cfg||{};
      var _svcN=((_cfg.services)||[]).length;
      var _photoN=((_cfg.photos)||[]).filter(function(u){return /^https:\/\//.test(String(u));}).length;
      var _steps=[
        {t:'Add your services & prices', ok:_svcN>0, r:'services'},
        {t:'Add photos of your work', ok:_photoN>0, r:'site'},
        {t:'Set your opening hours', ok:!!(S.avail&&(S.avail.salonHours||[]).some(function(h){return !h.closed;})) || (S.avail===undefined && !!String(_cfg.hours||'').trim()), r:'availability'},
        {t:'Add your address', ok:!!String(_cfg.address||'').trim(), r:'site'},
        {t:'Turn on payments (Stripe)', ok:!!(S.pay&&S.pay.connected&&S.pay.chargesEnabled), r:'payments'}
      ];
      var _doneN=_steps.filter(function(s){return s.ok;}).length;
      if(_doneN<_steps.length){
        h+='<div class="card"><div class="rowbtw"><div><h2>Finish setting up</h2>'
         + '<p class="sub">'+_doneN+' of '+_steps.length+' done — knock these out and your booking page is ready to share.</p></div>'
         + '<button class="btn sm" onclick="window.open(\''+esc(S.salon.url||('https://salonvine.com/s/'+slug))+'\',\'_blank\')">Preview my site</button></div>'
         + '<div style="margin-top:6px">'
         + _steps.map(function(s){
             return '<div style="display:flex;align-items:center;gap:11px;padding:11px 0;border-top:1px solid var(--line,#e3d9cf)">'
              + '<span style="width:22px;height:22px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:.8rem;'+(s.ok?'background:var(--good,#2e7d5b);color:#fff':'border:1px solid var(--line,#e3d9cf);color:var(--soft,#8a8078)')+'">'+(s.ok?'✓':'')+'</span>'
              + '<span style="flex:1;font-size:.95rem;'+(s.ok?'color:var(--soft,#8a8078);text-decoration:line-through':'')+'">'+esc(s.t)+'</span>'
              + (s.ok?'<span class="hint" style="margin:0">Done</span>':'<button class="btn ghost sm" onclick="go(\''+s.r+'\')">Do this</button>')
              + '</div>';
           }).join('')
         + '</div></div>';
      }
    }

    h+='<div class="card"><div class="rowbtw"><div><h2>Upcoming</h2><p class="sub">Everything not yet finished.</p></div>'
     + '<button class="btn sm" onclick="go(\'bookings\')">All requests</button></div>';
    h+= open.length ? '<div class="lst">'+open.slice(0,8).map(bookingRow).join('')+'</div>'
                    : empty('☀','Nothing booked yet — requests land here the moment a client books.');
    h+='</div>';

    if(news.length){
      h+='<div class="card"><h2>Waiting on you</h2><p class="sub">These clients requested a time and haven’t heard back.</p>'
       + '<div class="lst">'+news.map(bookingRow).join('')+'</div></div>';
    }
    return h;
  };


  /* ---------------- checkout (the register) ----------------
     amount -> hand the phone over for the tip -> pay (this phone or the
     customer's own via QR) -> paid. The card-processing fee (2.9% + 30c)
     is always added as its own line so the salon nets service + tip.     */
  function newSale(pre){
    return Object.assign({
      step:'amount', amountCents:0, tipCents:0, tipLabel:'', items:[],
      bookingId:'', service:'', client:'',
      saleId:'sl'+Date.now().toString(36)+Math.random().toString(36).slice(2,8),
      sessionId:'', url:'', baseCents:0, feeCents:0, totalCents:0, waiting:false
    }, pre||{});
  }
  /* matches pos-checkout.js clientFeeCents: 0 unless the owner passes the fee on, capped at 3% */
  function feeCentsFor(c){
    if(!(S.posReady&&S.posReady.passCardFee)) return 0;
    return Math.max(0, Math.min(Math.ceil((c+30)/(1-0.029))-c, Math.floor(c*0.03)));
  }
  /* The basket is priced again on the server before anything reaches Stripe;
     these are only so the screen can show a running total. */
  function posProductCents(p){
    return (p.items||[]).reduce(function(t,i){ return t + i.price*i.qty; },0);
  }
  function posBaseCents(p){ return (p.amountCents||0) + posProductCents(p); }

  VIEWS.checkout=function(){
    if(!S.pos) S.pos=newSale();
    if(S.posReady===undefined){
      S.posReady=null;
      api('pos-checkout?slug='+encodeURIComponent(slug)).then(function(r){
        S.posReady=(r.status===200&&r.data.ok)?r.data:{ready:false};
        if(S.route==='checkout') render();
      });
    }
    var p=S.pos;
    /* don't show the card form until we know Stripe is ready (no flash of a form that won't work) */
    if(S.posReady===null && !p.cashOnly){
      return '<div class="card"><h2>Checkout</h2>'+empty('$','Checking your payment setup…')+'</div>';
    }

    if(S.posReady && !S.posReady.ready){
      var isAdmin=me&&me.role==='admin';
      /* own === the salon marked this stylist independent (booth rent), so
         the money is hers and the Stripe account has to be hers too. */
      var own=!!S.posReady.own, hint, act;
      if(own){
        hint = S.posReady.connected
          ? 'Stripe still needs a few details from you before you can take cards. Pick up where you left off — it saves your progress.'
          : 'You take your own payments, so this is your own Stripe account and the money lands in your bank, not the salon\'s. Stripe asks for your bank details and a photo ID — that goes to Stripe, not to us.';
        act = '<button class="btn" id="payConnectBtn" onclick="doConnect(this)">'
            + (S.posReady.connected?'Finish my Stripe setup':'Set up my Stripe')
            + '</button><p class="msg" id="payMsg"></p>';
      } else if(isAdmin){
        hint = 'Connect your Stripe account first — it takes a few minutes and then this screen becomes your register.';
        act = '<button class="btn" onclick="go(\'payments\')">Set up payments</button>';
      } else {
        hint = 'Checkout is not set up yet. Ask the owner to finish Stripe setup on the Payments screen.';
        act = '';
      }
      if(!p.cashOnly){
        return '<div class="card"><h2>Checkout</h2>'
         + '<p class="sub">Ring up a sale right here — type the card in, or let the customer pay on their own phone.</p>'
         + '<p class="hint">'+hint+'</p>'
         + act
         + '<div class="vacts"><button class="btn ghost wide" onclick="posCashOnly()">Record a cash or other sale</button></div>'
         + '<p class="hint">Cash, Venmo, gift card — anything paid without a card here. No Stripe needed; it still counts in your sales and takes products off your stock.</p>'
         + '</div>';
      }
    }

    if(p.step==='amount'){
      var maySell = !!(S.posReady && S.posReady.canSellProducts);
      var prodCents = posProductCents(p);
      var basket='';
      if(maySell){
        basket = '<div class="fld"><label>Products</label>';
        if(!(p.items||[]).length){
          basket += '<p class="hint" style="margin:0 0 8px">Nothing added — the service amount above is the whole sale.</p>';
        } else {
          basket += '<div class="lst" style="margin-bottom:8px">'+p.items.map(function(i){
            return '<div class="li static"><div class="bd">'
              + '<div class="t1">'+esc(i.name)+'</div>'
              + '<div class="t2">'+centsFmt(i.price)+' each · '+centsFmt(i.price*i.qty)+'</div></div>'
              + '<div class="vacts" style="margin-top:0">'
              + '<button class="btn ghost sm" onclick="posItemQty(\''+esc(i.id)+'\',-1)">&minus;</button>'
              + '<span style="min-width:22px;text-align:center;align-self:center"><b>'+i.qty+'</b></span>'
              + '<button class="btn ghost sm" onclick="posItemQty(\''+esc(i.id)+'\',1)">+</button>'
              + '</div></div>';
          }).join('')+'</div>';
        }
        basket += '<button class="btn ghost" onclick="posPickProduct()">Add a product</button></div>';
      }
      return '<div class="card"><h2>New sale</h2>'
       + '<p class="sub">'+(p.client?esc(p.client)+(p.service?' · '+esc(p.service):''):(maySell?'Service amount, then add any products.':'Enter the amount for the service.'))+'</p>'
       + '<div class="posamt"><span>$</span><input id="pos-amt" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" value="'+(p.amountCents?(p.amountCents/100).toFixed(2):'')+'"></div>'
       + (maySell?'<p class="hint" style="margin-top:2px;text-align:center">Service only — products add on below</p>':'')
       + basket
       + (prodCents?'<p class="hint" style="text-align:right"><b>Sale so far: '+centsFmt(posBaseCents(p))+'</b></p>':'')
       + (p.service?'':'<div class="fld"><label for="pos-svc">What was it for? (shows on their receipt)</label><input id="pos-svc" type="text" maxlength="80" placeholder="e.g. Cut &amp; style" value="'+esc(p.service)+'"></div>')
       + '<div class="fld"><label for="pos-phone">Customer\'s phone (texts them a receipt)</label><input id="pos-phone" type="tel" inputmode="tel" maxlength="16" placeholder="(555) 555-5555" value="'+esc(p.custPhone||'')+'"></div>'
       + '<div class="fld"><label for="pos-email">Customer\'s email (emails the receipt)</label><input id="pos-email" type="email" inputmode="email" maxlength="120" placeholder="them@example.com" value="'+esc(p.custEmail||'')+'"></div>'
       + '<p class="hint" style="margin-top:2px">Both optional — the receipt ends with a link to book their next appointment.</p>'
       + (p.cashOnly
           ? '<button class="btn wide" onclick="posToTip()">Continue</button>'
           : '<button class="btn wide" onclick="posToTip()">Continue to tip</button>')
       + '<p class="msg" id="posMsg"></p>'
       + (p.cashOnly
           ? '<p class="hint">Paid in cash or another way — no card fee. You\'ll confirm on the next screen.</p>'
           : (S.posReady&&S.posReady.passCardFee
              ? '<p class="hint">A card processing fee (up to 3%) is added to the client\'s total at the end, as set on the Payments screen.</p>'
              : '<p class="hint">Card payments go to your Stripe account; Stripe\'s standard processing fee comes out of the payout.</p>'))
       + '</div>';
    }

    if(p.step==='tip'){
      function tipBtn(pct){
        var t=Math.round(p.amountCents*pct/100);
        return '<button class="tipbtn" onclick="posTip('+t+',\''+pct+'%\')"><b>'+pct+'%</b><span>'+centsFmt(t)+'</span></button>';
      }
      return '<div class="card poscust"><h2>Add a tip?</h2>'
       + '<p class="sub">'+esc(p.service||'Service')+' — '+centsFmt(p.amountCents)
       + (posProductCents(p)?' · products '+centsFmt(posProductCents(p)):'')+'</p>'
       + '<div class="tipgrid">'+tipBtn(15)+tipBtn(20)+tipBtn(25)
       + '<button class="tipbtn" onclick="posTipCustom()"><b>Custom</b><span>you choose</span></button></div>'
       + '<div id="posTipCustom" class="hidden"><div class="posamt sm"><span>$</span><input id="pos-tip" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00"></div>'
       + '<button class="btn wide" onclick="posTipCustomGo()">Add tip</button></div>'
       + '<button class="btn ghost wide" onclick="posTip(0,\'\')">No tip</button>'
       + '<p class="hint" style="text-align:center">Hand the phone to your client for this part.</p>'
       + '</div>';
    }

    if(p.step==='cash'){
      var cbase=posBaseCents(p);
      var crows=(p.amountCents?'<div class="totline"><span>'+esc(p.service||'Service')+'</span><span>'+centsFmt(p.amountCents)+'</span></div>':'')
       + (p.items||[]).map(function(i){
           return '<div class="totline"><span>'+esc(i.name)+(i.qty>1?' &times;'+i.qty:'')+'</span><span>'+centsFmt(i.price*i.qty)+'</span></div>';
         }).join('')
       + (p.tipCents?'<div class="totline"><span>Tip'+(p.tipLabel?' ('+esc(p.tipLabel)+')':'')+'</span><span>'+centsFmt(p.tipCents)+'</span></div>':'')
       + '<div class="totline grand"><span>Total</span><span>'+centsFmt(cbase+p.tipCents)+'</span></div>';
      return '<div class="card"><h2>Paid another way</h2>'
       + '<p class="sub">'+(p.client?esc(p.client)+' · ':'')+'no card fee — you\'re just recording the sale.</p>'
       + '<div class="totbox">'+crows+'</div>'
       + '<div class="fld"><label for="pos-method">How did they pay?</label><select id="pos-method">'
       + '<option value="cash"'+(p.method!=='other'?' selected':'')+'>Cash</option>'
       + '<option value="other"'+(p.method==='other'?' selected':'')+'>Another way (Venmo, gift card, etc.)</option></select></div>'
       + '<div class="vacts"><button class="btn wide" id="posCashBtn" onclick="posCashGo(this)">Mark as paid</button>'
       + (S.posReady&&S.posReady.ready?'<button class="btn ghost wide" onclick="posBackToCard()">Take a card instead</button>':'')
       + '</div><p class="msg" id="posMsg"></p>'
       + '<button class="btn ghost wide" onclick="posReset()">Cancel this sale</button></div>';
    }

    if(p.step==='pay'){
      var payBase=p.baseCents||posBaseCents(p);
      var rows=(p.amountCents?'<div class="totline"><span>'+esc(p.service||'Service')+'</span><span>'+centsFmt(p.amountCents)+'</span></div>':'')
       + (p.items||[]).map(function(i){
           return '<div class="totline"><span>'+esc(i.name)+(i.qty>1?' &times;'+i.qty:'')+'</span><span>'+centsFmt(i.price*i.qty)+'</span></div>';
         }).join('')
       + (!p.amountCents&&!(p.items||[]).length?'<div class="totline"><span>'+esc(p.service||'Service')+'</span><span>'+centsFmt(payBase)+'</span></div>':'')
       + (p.tipCents?'<div class="totline"><span>Tip'+(p.tipLabel?' ('+esc(p.tipLabel)+')':'')+'</span><span>'+centsFmt(p.tipCents)+'</span></div>':'')
       + ((p.feeCents||feeCentsFor(payBase+p.tipCents))?'<div class="totline"><span>Card processing fee</span><span>'+centsFmt(p.feeCents||feeCentsFor(payBase+p.tipCents))+'</span></div>':'')
       + '<div class="totline grand"><span>Total</span><span>'+centsFmt(p.totalCents||(payBase+p.tipCents+feeCentsFor(payBase+p.tipCents)))+'</span></div>';
      var h='<div class="card"><h2>Take the payment</h2>'
       + '<p class="sub">'+(p.client?esc(p.client)+' · ':'')+'either phone works — the money lands in your Stripe account.</p>'
       + '<div class="totbox">'+rows+'</div>';
      if(!p.sessionId){
        h+='<p class="msg" id="posMsg"></p><div class="empty"><div class="big">…</div>Getting the card reader ready…</div>';
      } else {
        var rdrs=(S.readers||[]);
        if(S.readers===undefined) loadReaders();
        h+=(rdrs.length?'<div class="vacts">'+rdrs.map(function(rd){
              return '<button class="btn wide" onclick="posReaderCharge(\''+esc(rd.id)+'\')"'+(rd.status==='offline'?' title="This reader looks offline — check it\'s on and connected to Wi-Fi"':'')+'>Charge on card reader'+(rdrs.length>1?' — '+esc(rd.label):'')+(rd.status==='offline'?' (offline)':'')+'</button>';
            }).join('')+'</div>':'')
         + (p.readerPi?'<div class="waitline"><span class="spin"></span> Waiting for the card on the reader&hellip; <a href="#" onclick="posReaderCancel();return false">Cancel on reader</a></div>':'')
         + '<div class="vacts">'
         + '<button class="btn '+(rdrs.length?'ghost ':'')+'wide" onclick="posOpen()">Type the card on this phone</button>'
         + '<button class="btn ghost wide" onclick="posShowQR()">Customer pays on their phone</button>'
         + '<button class="btn ghost wide" onclick="posToCash()">Paid in cash / another way</button></div>'
         + '<div id="posqrwrap" class="hidden"><div class="qrbox" id="posqr"></div>'
         + '<p class="hint" style="text-align:center">They scan this with their camera, then pay with Apple&nbsp;Pay, Google&nbsp;Pay or their card — that\'s their tap-to-pay.</p></div>'
         + (p.waiting?'<div class="waitline"><span class="spin"></span> Waiting for the payment&hellip; this updates by itself.</div>':'')
         + '<p class="msg" id="posMsg"></p>';
      }
      h+='<button class="btn ghost wide" onclick="posReset()">Cancel this sale</button></div>';
      return h;
    }

    /* paid */
    return '<div class="card poscust"><div class="paydone">✓</div>'
     + '<h2 style="text-align:center">Paid — '+centsFmt(p.totalCents)+'</h2>'
     + '<p class="sub" style="text-align:center">'+esc(p.service||'Service')+' '+centsFmt(p.baseCents)
     + (p.tipCents?' + '+centsFmt(p.tipCents)+' tip':'')
     + (p.paidMethod?' · '+(p.paidMethod==='cash'?'cash':'paid another way'):(p.feeCents?' + '+centsFmt(p.feeCents)+' card fee':''))+'</p>'
     + '<div class="vacts"><button class="btn wide" onclick="posReset()">New sale</button>'
     + (p.bookingId?'<button class="btn ghost wide" onclick="posReset();go(\'calendar\')">Back to calendar</button>':'')
     + '</div></div>';
  };

  window.posFromBooking=function(id){
    var b=S.bookings.filter(function(x){return String(x.id)===String(id);})[0]||{};
    var pre={bookingId:String(id),service:b.service||'',client:b.name||''};
    /* Best-effort prefill from the service menu ("$45" -> 4500). */
    var svc=((S.cfg&&S.cfg.services)||[]).filter(function(s){return s&&s.name===b.service;})[0];
    if(svc&&svc.price){
      var m=String(svc.price).replace(/,/g,'').match(/(\d+(?:\.\d{1,2})?)/);
      if(m) pre.amountCents=Math.round(parseFloat(m[1])*100);
    }
    S.pos=newSale(pre);
    closeModal(); go('checkout');
  };
  window.posToTip=function(){
    hideMsg('posMsg');
    var raw=parseFloat($('pos-amt').value);
    if(!isFinite(raw)||raw<0) raw=0;
    var prod=posProductCents(S.pos);
    /* A retail-only sale is a real sale: the service box may be empty as
       long as something is in the basket. */
    if(raw<0.5 && !prod) return msg('posMsg','Enter an amount of at least $0.50, or add a product.');
    if((raw*100)+prod>1000000) return msg('posMsg','That sale is over the $10,000 limit.');
    S.pos.amountCents=Math.round(raw*100);
    var sv=$('pos-svc'); if(sv&&sv.value.trim()) S.pos.service=sv.value.trim();
    var ph=$('pos-phone'); if(ph) S.pos.custPhone=ph.value.trim();
    var em=$('pos-email'); if(em) S.pos.custEmail=em.value.trim();
    if(S.pos.custEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(S.pos.custEmail)){
      return msg('posMsg','That email does not look right - fix it or clear it.');
    }
    /* Fresh sale id each pass through this step: the id guards double-taps on
       one attempt, but an edited amount is a NEW attempt — reusing the id
       would trip Stripe's idempotency check. */
    S.pos.saleId='sl'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
    /* Nobody tips on a bottle of shampoo. Straight to payment. */
    if(!S.pos.amountCents){ posTip(0,''); return; }
    S.pos.step='tip'; render();
  };
  window.posTip=function(tipCents,label){
    S.pos.tipCents=tipCents; S.pos.tipLabel=label;
    if(S.pos.cashOnly){ S.pos.step='cash'; render(); return; }
    S.pos.step='pay'; render(); posCreate();
  };
  /* Cash / Venmo / gift card: no Stripe, no fee, still a sale. */
  window.posCashOnly=function(){
    /* Keep whatever the sale already knows (it may have come from a booking). */
    var keep=S.pos||{};
    S.pos=newSale({cashOnly:true, bookingId:keep.bookingId||'', service:keep.service||'', client:keep.client||'', amountCents:keep.amountCents||0});
    render();
  };
  window.posToCash=function(){ S.pos.step='cash'; S.pos.sessionId=''; S.pos.url=''; S.pos.waiting=false; render(); };
  window.posBackToCard=function(){ S.pos.step='pay'; render(); posCreate(); };
  window.posCashGo=function(btn){
    var p=S.pos; hideMsg('posMsg');
    var sel=$('pos-method'); p.method=(sel&&sel.value==='other')?'other':'cash';
    if(btn){ btn.disabled=true; btn.textContent='Saving…'; }
    api('pos-cash','POST',{slug:slug,amountCents:p.amountCents,tipCents:p.tipCents,
      bookingId:p.bookingId,service:p.service,client:p.client,saleId:p.saleId,method:p.method,
      items:(p.items||[]).map(function(i){ return {id:i.id,qty:i.qty}; }),
      customerPhone:p.custPhone||'',customerEmail:p.custEmail||''}).then(function(r){
      if(S.pos!==p) return;
      if(r.status===200&&r.data.ok){
        p.baseCents=r.data.baseCents; p.tipCents=r.data.tipCents; p.totalCents=r.data.totalCents; p.feeCents=0;
        p.paidMethod=p.method; p.step='paid';
        if((p.items||[]).length){ S.posProducts=undefined; S.products=undefined; }
        S.sales=undefined;
        toast('Sale recorded — '+centsFmt(p.totalCents),'ok');
        if(p.bookingId) loadBookings();
        render();
      } else {
        if(btn){ btn.disabled=false; btn.textContent='Mark as paid'; }
        msg('posMsg', r.data.error||'Could not record the sale.');
      }
    });
  };
  window.posTipCustom=function(){ show($('posTipCustom'),true); $('pos-tip').focus(); };
  window.posTipCustomGo=function(){
    var raw=parseFloat($('pos-tip').value); if(!isFinite(raw)||raw<0) raw=0;
    posTip(Math.round(raw*100),'custom');
  };
  function posCreate(){
    var p=S.pos;
    api('pos-checkout','POST',{slug:slug,amountCents:p.amountCents,tipCents:p.tipCents,
      bookingId:p.bookingId,service:p.service,client:p.client,saleId:p.saleId,
      items:(p.items||[]).map(function(i){ return {id:i.id,qty:i.qty}; }),
      customerPhone:p.custPhone||'',customerEmail:p.custEmail||''}).then(function(r){
      if(S.pos!==p||p.step!=='pay') return;
      if(r.status===200&&r.data.ok){
        p.sessionId=r.data.sessionId; p.url=r.data.url;
        p.baseCents=r.data.baseCents; p.feeCents=r.data.feeCents; p.totalCents=r.data.totalCents;
        render(); posPoll(p);
      } else {
        p.step='amount'; render();
        setTimeout(function(){ msg('posMsg', r.data.error||'Could not start the checkout.'); },0);
      }
    });
  }
  window.posOpen=function(){
    var p=S.pos; if(!p.url) return;
    p.waiting=true; render();
    window.open(p.url,'_blank');
  };
  window.posShowQR=function(){
    var p=S.pos; if(!p.url) return;
    p.waiting=true; render();
    var w=$('posqrwrap'), box=$('posqr');
    if(!w||!box) return;
    show(w,true);
    if(typeof qrcode==='function'){
      try{
        var q=qrcode(0,'M'); q.addData(p.url); q.make();
        box.innerHTML=q.createSvgTag({cellSize:5,margin:2,scalable:true});
      }catch(e){ box.innerHTML=''; }
    }
    if(!box.innerHTML){
      box.innerHTML='<button class="btn sm" onclick="posCopyLink()">Copy payment link</button>';
    }
  };
  window.posCopyLink=function(){
    try{ navigator.clipboard.writeText(S.pos.url); toast('Payment link copied — text it to them','ok'); }
    catch(e){ toast('Could not copy — use "Type the card on this phone" instead','err'); }
  };
  function posPoll(p){
    if(S.pos!==p||p.step!=='pay'||!p.sessionId) return;
    api('pos-confirm','POST',{slug:slug,sessionId:p.sessionId}).then(function(r){
      if(S.pos!==p||p.step!=='pay') return;
      if(r.status===200&&r.data.ok&&r.data.paid){
        p.totalCents=r.data.amountCents||p.totalCents;
        p.step='paid';
        /* Stock just moved on the server; forget the cached shelf so the
           next sale sees real counts. */
        if((p.items||[]).length){ S.posProducts=undefined; S.products=undefined; }
        toast('Payment received — '+centsFmt(p.totalCents),'ok');
        if(p.bookingId) loadBookings(); else render();
        if(S.route==='checkout') render();
        return;
      }
      setTimeout(function(){ posPoll(p); },3000);
    });
  }
  window.posReset=function(){ if(S.pos&&S.pos.readerPi) posReaderCancel(true); S.pos=newSale(); if(S.route==='checkout') render(); };

  /* ---- countertop card reader (Stripe Terminal smart reader) ---- */
  function loadReaders(){
    if(S.readersLoading) return; S.readersLoading=true;
    api('pos-reader?slug='+encodeURIComponent(slug)).then(function(r){
      S.readersLoading=false;
      S.readers=(r.status===200&&r.data.ok)?(r.data.readers||[]):[];
      if(S.route==='checkout'||S.route==='payments') render();
    });
  }
  window.loadReaders=loadReaders;
  window.readerAdd=function(btn){
    hideMsg('rdMsg'); btn.disabled=true;
    api('pos-reader','POST',{slug:slug,action:'add',code:$('rd-code').value,label:$('rd-label').value,
      line1:$('rd-line1').value,city:$('rd-city').value,state:$('rd-state').value,postal:$('rd-zip').value,locationName:S.salon&&S.salon.name}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('rdMsg',(r.data&&r.data.error)||'Could not add the reader.');
      toast('Reader added','ok'); S.readers=undefined; loadReaders();
    });
  };
  window.readerRemove=function(id){
    if(!confirm('Remove this card reader from the salon?')) return;
    api('pos-reader','POST',{slug:slug,action:'remove',readerId:id}).then(function(r){
      if(!(r.status===200&&r.data.ok)) return toast((r.data&&r.data.error)||'Could not remove it','err');
      toast('Reader removed','ok'); S.readers=undefined; loadReaders();
    });
  };
  window.posReaderCharge=function(readerId){
    var p=S.pos; hideMsg('posMsg');
    api('pos-checkout','POST',{slug:slug,amountCents:p.amountCents,tipCents:p.tipCents,readerId:readerId,
      bookingId:p.bookingId,service:p.service,client:p.client,saleId:p.saleId+'r',
      items:(p.items||[]).map(function(i){ return {id:i.id,qty:i.qty}; }),
      customerPhone:p.custPhone||'',customerEmail:p.custEmail||''}).then(function(r){
      if(S.pos!==p) return;
      if(!(r.status===200&&r.data.ok)) return msg('posMsg',(r.data&&r.data.error)||'The reader didn\'t start.');
      p.readerPi=r.data.paymentIntentId; p.readerId=readerId; p.totalCents=r.data.totalCents; p.feeCents=r.data.feeCents;
      render(); toast('Hand the client the reader — tap, insert or swipe','ok'); posReaderPoll(p);
    });
  };
  function posReaderPoll(p){
    if(S.pos!==p||p.step!=='pay'||!p.readerPi) return;
    api('pos-confirm','POST',{slug:slug,paymentIntentId:p.readerPi,readerId:p.readerId}).then(function(r){
      if(S.pos!==p||p.step!=='pay'||!p.readerPi) return;
      if(r.status===200&&r.data.ok&&r.data.paid){
        p.totalCents=r.data.amountCents||p.totalCents; p.step='paid'; p.readerPi=null;
        if((p.items||[]).length){ S.posProducts=undefined; S.products=undefined; }
        toast('Payment received — '+centsFmt(p.totalCents),'ok');
        if(p.bookingId) loadBookings(); render(); return;
      }
      if(r.status===200&&r.data&&r.data.failed){
        p.readerPi=null; render(); setTimeout(function(){ msg('posMsg','Reader: '+r.data.failed+' Try again or use another way to pay.'); },0); return;
      }
      setTimeout(function(){ posReaderPoll(p); },2000);
    });
  }
  window.posReaderCancel=function(quiet){
    var p=S.pos; if(!p||!p.readerId) return;
    api('pos-reader','POST',{slug:slug,action:'cancel',readerId:p.readerId});
    p.readerPi=null; if(!quiet){ render(); toast('Cancelled on the reader','ok'); }
  };

  /* ---- retail on a checkout ----
     The list is the salon's own Inventory. Prices shown here are for the
     person ringing it up; the server prices the sale again from the same
     table before it reaches Stripe, so a fiddled price goes nowhere. */
  window.posPickProduct=function(){
    if(S.posProducts===undefined){
      openModal('<h3>Products</h3><p class="hint">Loading your shelf…</p>');
      api('products?slug='+encodeURIComponent(slug)).then(function(r){
        S.posProducts=(r.status===200&&r.data.ok)?(r.data.products||[]):[];
        posPickProduct();
      });
      return;
    }
    var list=(S.posProducts||[]).filter(function(x){ return x.active!==false && x.price>0; });
    var h='<h3>Add a product</h3>';
    if(!list.length){
      h+='<p class="hint">Nothing on the shelf yet'+((me&&me.role==='admin')?' — add products on the Inventory screen.':' — ask the owner to add products on the Inventory screen.')+'</p>'
       + '<button class="btn ghost wide" onclick="closeModal()">Close</button>';
      return openModal(h);
    }
    h+='<div class="fld"><input id="pp-q" type="text" placeholder="Search" oninput="posPickFilter()"></div>'
     + '<div class="lst" id="pp-list">'+list.map(function(x){
        var out=(x.stock<=0);
        return '<button class="li" data-nm="'+esc((x.name||'').toLowerCase())+'" '
          + (out?'disabled style="opacity:.5"':'onclick="posAddItem(\''+esc(x.id)+'\')"')+'>'
          + '<div class="bd"><div class="t1">'+esc(x.name)+'</div>'
          + '<div class="t2">'+centsFmt(x.price)+' · '+(out?'out of stock':(x.stock+' on the shelf'))+'</div></div></button>';
      }).join('')+'</div>'
     + '<button class="btn ghost wide" onclick="closeModal()">Done</button>';
    openModal(h);
  };
  window.posPickFilter=function(){
    var q=($('pp-q').value||'').toLowerCase().trim();
    [].forEach.call($('pp-list').children,function(el){
      el.style.display = (!q || (el.getAttribute('data-nm')||'').indexOf(q)!==-1) ? '' : 'none';
    });
  };
  window.posAddItem=function(id){
    var x=(S.posProducts||[]).filter(function(y){return y.id===id;})[0]; if(!x) return;
    if(!S.pos) S.pos=newSale();
    if(!S.pos.items) S.pos.items=[];
    var have=S.pos.items.filter(function(i){return i.id===id;})[0];
    /* Never let the basket promise more than the shelf holds. */
    var cap=Math.max(1, Number(x.stock)||0);
    if(have){ if(have.qty>=cap) return toast('That is all you have on the shelf','err'); have.qty++; }
    else S.pos.items.push({id:x.id,name:x.name,price:x.price,qty:1,stock:cap});
    closeModal(); render();
  };
  window.posItemQty=function(id,delta){
    var it=(S.pos.items||[]).filter(function(i){return i.id===id;})[0]; if(!it) return;
    it.qty+=delta;
    if(it.qty<1){ S.pos.items=S.pos.items.filter(function(i){return i.id!==id;}); }
    else if(it.qty>it.stock){ it.qty=it.stock; toast('That is all you have on the shelf','err'); }
    render();
  };

  /* How this person gets paid, in words the owner can act on. The Stripe
     part only matters for independents — a commission stylist has nothing
     of her own to set up. */
  function sellNote(u){
    return u.canSellProducts===false ? 'Cannot sell products' : 'Can sell products';
  }
  function sellPicker(u){
    var on = u.canSellProducts!==false;
    return '<select style="width:auto;padding:6px 8px;font-size:13px" '
         + 'onchange="setCanSell(\''+esc(u.email)+'\',this)">'
         + '<option value="yes"'+(on?' selected':'')+'>Can sell products</option>'
         + '<option value="no"'+(on?'':' selected')+'>No products</option>'
         + '</select>';
  }
  function payTypeNote(u){
    if(u.payType!=='independent') return 'Commission — sales go to the salon';
    if(u.ownStripeReady)     return 'Independent — own Stripe ready';
    if(u.ownStripeConnected) return 'Independent — Stripe not finished';
    return 'Independent — no Stripe set up yet';
  }
  function payTypePicker(u){
    var ind = u.payType==='independent';
    return '<select style="width:auto;padding:6px 8px;font-size:13px" '
         + 'onchange="setPayType(\''+esc(u.email)+'\',this)">'
         + '<option value="commission"'+(ind?'':' selected')+'>Commission</option>'
         + '<option value="independent"'+(ind?' selected':'')+'>Independent</option>'
         + '</select>';
  }

  /* ---------------- managers ---------------- */
  function ownersCard(){
    var o=S.owners;
    /* Managers get the same portal minus anything that could take the salon
       off the owner: they cannot add another manager, remove a login, or
       hand the salon on. The endpoints refuse it too — this only keeps them
       from tapping a button that was always going to say no. */
    var iAmManager = !!(me && me.manager) || !!(o && o.youAreManager);
    var h='<div class="card"><div class="rowbtw"><div><h2>Owners &amp; managers</h2>'
      + '<p class="sub">'+(iAmManager
          ? 'The owner-level logins for this salon. Only the owner can add or remove them.'
          : 'Owner-level logins for this salon. A manager works alongside you with the full owner portal; you can remove them any time. Handing the whole salon to a new owner is done from <a href="#" onclick="go(\'account\');return false">Account</a>.')+'</p></div>'
      + (iAmManager?'':'<div class="vacts"><button class="btn ghost sm" onclick="openOwnerInvite()">+ Add a manager</button></div>')+'</div>';
    if(o===undefined) return h+empty('⚑','Loading…')+'</div>';
    if(o===null) return h+'<p class="hint">Could not load owners right now.</p></div>';
    h+='<div class="lst">';
    (o.owners||[]).forEach(function(u){
      h+='<div class="li static"><div class="av">'+esc(initials(u.name||u.email))+'</div><div class="bd"><div class="t1">'+esc(u.name||u.email)+' <span class="chip neut">'+(u.manager?'Manager':'Owner')+'</span>'+(u.me?' <span class="chip live">You</span>':'')+'</div><div class="t2">'+esc(u.email)+'</div></div>'
        + ((!u.me && !iAmManager)?'<div class="vacts"><button class="btn ghost sm" onclick="ownerRevoke(\''+esc(u.email)+'\',\''+esc(u.name||u.email)+'\')">Remove</button></div>':'')+'</div>';
    });
    (o.pending||[]).forEach(function(u){
      h+='<div class="li static"><div class="av">'+esc(initials(u.name||u.email))+'</div><div class="bd"><div class="t1">'+esc(u.name||u.email)+' <span class="chip warnc">Manager invited</span></div><div class="t2">'+esc(u.email)+' · waiting for them to set a password</div></div>'
        + (iAmManager?'':'<div class="vacts"><button class="btn ghost sm" onclick="ownerAction(\'resend\',\''+esc(u.email)+'\',this)">Resend</button><button class="btn ghost sm" onclick="ownerAction(\'cancel\',\''+esc(u.email)+'\',this)">Cancel</button></div>')+'</div>';
    });
    return h+'</div></div>';
  }
  window.openOwnerInvite=function(){
    openModal('<h3>Add a manager</h3>'
      + '<p class="msub">They get an email to set a password and then have the full owner portal alongside you. You can remove them any time.</p>'
      + '<div class="fld"><label for="oi-name">Full name</label><input id="oi-name"></div>'
      + '<div class="fld"><label for="oi-email">Email</label><input id="oi-email" type="email" inputmode="email"></div>'
      + '<div class="mact"><button class="btn" onclick="ownerInvite(this)">Send the invite</button><button class="btn ghost" onclick="closeModal()">Cancel</button></div><p class="msg" id="oiMsg"></p>');
  };
  window.ownerInvite=function(btn){
    hideMsg('oiMsg'); btn.disabled=true;
    api('ownership','POST',{slug:slug,action:'invite',name:$('oi-name').value.trim(),email:$('oi-email').value.trim()}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('oiMsg',(r.data&&r.data.error)||'Could not send that.');
      S.owners={owners:r.data.owners||[],pending:r.data.pending||[]};
      closeModal(); render();
      if(r.data.emailSent) toast('Invite sent','ok');
      else openModal('<h3>Email didn\'t go out</h3><p class="msub">Send them this link yourself:</p><p style="word-break:break-all;font-size:.85rem">'+esc(r.data.link||'')+'</p><div class="mact"><button class="btn ghost" onclick="closeModal()">Close</button></div>');
    });
  };
  window.ownerAction=function(action,email,btn){
    if(btn) btn.disabled=true;
    api('ownership','POST',{slug:slug,action:action,email:email}).then(function(r){
      if(btn) btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return toast((r.data&&r.data.error)||'Could not do that','err');
      S.owners={owners:r.data.owners||[],pending:r.data.pending||[]}; render();
      toast(action==='cancel'?'Invite cancelled':action==='resend'?(r.data.emailSent?'Sent again':'Could not email — try again'):'Removed','ok');
    });
  };
  window.ownerRevoke=function(email,name){
    openModal('<h3>Remove '+esc(name)+'?</h3><p class="msub">Their owner login stops working right away. Nothing else changes.</p><div class="mact"><button class="btn danger" onclick="closeModal();ownerAction(\'revoke\',\''+esc(email)+'\')">Remove</button><button class="btn ghost" onclick="closeModal()">Keep</button></div>');
  };
  function loadOwners(){
    return api('ownership?slug='+encodeURIComponent(slug)).then(function(r){
      S.owners=(r.status===200&&r.data.ok)?{owners:r.data.owners||[],pending:r.data.pending||[]}:null;
      if(S.route==='staff') render();
    });
  }

  /* ---------------- account (the owner's own settings) ---------------- */
  VIEWS.account=function(){
    var a=S.account;
    if(a===undefined) return '<div class="card"><h2>Account</h2>'+empty('⚙','Loading…')+'</div>';
    if(a===null) return '<div class="card"><h2>Account</h2>'+empty('⚙','Could not load this right now.')+'</div>';
    /* A manager may rename herself and change her own password. Handing the
       salon to a new email, and unhooking the salon's Stripe, belong to the
       owner alone — the endpoints refuse both, so this just keeps her from
       filling in a form that was always going to be turned down. */
    var iAmManager = !!a.isManager || !!(me && me.manager);
    var h='<div class="card"><h2>'+(iAmManager?'Your login':'Owner')+'</h2><p class="sub">'+(iAmManager
        ? 'Your own name and sign-in email for this salon. Only the salon owner can hand the salon to someone else.'
        : 'The person who owns this salon on SalonVine. Selling or handing the salon over? Put the new owner\'s email here — they get a "set your password" email, your password stops working the moment they set theirs, and everything else (bookings, clients, team, menu, website) stays exactly as it is.')+'</p>'
      + '<div class="frow"><div class="fld"><label for="ac-name">Name</label><input id="ac-name" value="'+esc(a.owner.name)+'"></div>'
      + '<div class="fld"><label for="ac-email">Email (this is your login)</label><input id="ac-email" type="email" inputmode="email" value="'+esc(a.owner.email)+'"'+(iAmManager?' readonly':'')+'></div></div>'
      + '<div class="vacts"><button class="btn" onclick="accountOwner(this)">Save</button></div><p class="msg" id="acMsg"></p></div>';
    h+='<div class="card"><h2>Password</h2>'
      + '<div class="frow"><div class="fld"><label for="ac-cur">Current password</label><input id="ac-cur" type="password" autocomplete="current-password"></div>'
      + '<div class="fld"><label for="ac-new">New password (8+ characters)</label><input id="ac-new" type="password" autocomplete="new-password"></div></div>'
      + '<div class="vacts"><button class="btn" onclick="accountPassword(this)">Change password</button></div><p class="msg" id="acPwMsg"></p></div>';
    h+='<div class="card"><h2>Stripe — deposits &amp; checkout</h2>'
      + (a.stripe.connected
          ? '<p class="sub">Connected (account ending <b>'+esc(a.stripe.accountId)+'</b>)'+(a.stripe.chargesEnabled?' and taking payments.':' — setup not finished yet.')+' Deposits and checkout money land in this Stripe account. New owner? Disconnect it and connect your own under Payments.</p>'
            + '<div class="vacts">'+(iAmManager?'':'<button class="btn ghost danger" onclick="accountStripeDisconnect()">Disconnect this Stripe account</button>')+'<button class="btn ghost" onclick="go(\'payments\')">Open Payments</button></div>'
          : '<p class="sub">No Stripe account connected. Connect one under Payments to take deposits and checkout payments.</p><div class="vacts"><button class="btn" onclick="go(\'payments\')">Set up in Payments</button></div>')
      + '</div>';
    /* the plan card is the old "My plan" screen, folded in here */
    h+=VIEWS.billing();
    return h;
  };
  window.accountOwner=function(btn){
    hideMsg('acMsg');
    var email=$('ac-email').value.trim().toLowerCase(), name=$('ac-name').value.trim();
    var changing = S.account && email!==S.account.owner.email;
    var go2=function(){
      btn.disabled=true;
      api('account','POST',{slug:slug,action:'owner',name:name,email:email}).then(function(r){
        btn.disabled=false;
        if(!(r.status===200&&r.data.ok)) return msg('acMsg',(r.data&&r.data.error)||'Could not save.');
        if(r.data.handedOver){
          openModal('<h3>Owner changed</h3><p class="msub">'+(r.data.emailSent?'<b>'+esc(r.data.email)+'</b> has been emailed a link to set a password. Your login stops working now.':'The email could not be sent. Pass this link to <b>'+esc(r.data.email)+'</b>: <span style="word-break:break-all">'+esc(r.data.link||'')+'</span>')+'</p><div class="mact"><button class="btn" onclick="closeModal();api(\'logout\',\'POST\').then(function(){location.reload();})">Sign out</button></div>');
          return;
        }
        S.account={owner:r.data.owner,stripe:r.data.stripe,billing:r.data.billing}; me.name=name; toast('Saved','ok'); render();
      });
    };
    if(changing){
      openModal('<h3>Hand this salon to '+esc(email)+'?</h3><p class="msub">They\'ll get an email to set a password. <b>Your login closes as soon as you press Yes</b> — you won\'t be able to get back in unless they add you as a manager. Bookings, clients, team, menu and website are untouched. The Stripe account and the SalonVine subscription card stay as they are until someone changes them on this screen.</p><div class="mact"><button class="btn danger" id="ac-yes">Yes, hand it over</button><button class="btn ghost" onclick="closeModal()">Cancel</button></div>');
      $('ac-yes').onclick=function(){ closeModal(); go2(); };
    } else go2();
  };
  window.accountPassword=function(btn){
    hideMsg('acPwMsg'); btn.disabled=true;
    api('account','POST',{slug:slug,action:'password',current:$('ac-cur').value,next:$('ac-new').value}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('acPwMsg',(r.data&&r.data.error)||'Could not change it.');
      $('ac-cur').value=''; $('ac-new').value=''; msg('acPwMsg','Password changed',true);
    });
  };
  window.accountStripeDisconnect=function(){
    openModal('<h3>Disconnect Stripe?</h3><p class="msub">Deposits and checkout stop until a new Stripe account is connected under Payments. Money already in the old account stays there — this only unlinks it from the salon.</p><div class="mact"><button class="btn danger" onclick="closeModal();accountStripeDo()">Disconnect</button><button class="btn ghost" onclick="closeModal()">Keep</button></div>');
  };
  window.accountStripeDo=function(){
    api('account','POST',{slug:slug,action:'stripe-disconnect'}).then(function(r){
      if(!(r.status===200&&r.data.ok)) return toast((r.data&&r.data.error)||'Could not disconnect','err');
      S.account={owner:r.data.owner,stripe:r.data.stripe,billing:r.data.billing}; S.pay=undefined; toast('Stripe disconnected','ok'); render(); if(typeof loadPayments==='function') loadPayments();
    });
  };
  function loadAccount(){
    return api('account?slug='+encodeURIComponent(slug)).then(function(r){
      S.account=(r.status===200&&r.data.ok)?{owner:r.data.owner,stripe:r.data.stripe,billing:r.data.billing}:null;
      if(S.route==='account') render();
    });
  }

  VIEWS.staff=function(){
    var h=ownersCard();
    h+='<div class="card"><h2>Add a stylist</h2><p class="sub">They get an invite by email and text — they tap it, set a password, and they\'re in. Use the same name that shows on your booking site.</p>'
     + '<div class="fld"><label for="ns-name">Full name</label><input id="ns-name" type="text" placeholder="e.g. Alexis Morris"></div>'
     + '<div class="fld"><label for="ns-email">Email</label><input id="ns-email" type="email" inputmode="email"></div>'
     + '<div class="fld"><label for="ns-phone">Cell number (for the text invite)</label><input id="ns-phone" type="tel" inputmode="tel" placeholder="optional"></div>'
     + '<button class="btn" onclick="addStylist()">Add &amp; send invite</button><p class="msg" id="addMsg"></p></div>';

    h+='<div class="card"><h2>Team</h2>'
     + '<p class="sub">Set how each person gets paid. <b>Commission</b> means their card sales go into the salon\'s Stripe account — yours. <b>Independent</b> (booth or chair rent) means they connect their own Stripe and the money goes straight to them; they do that themselves from their Checkout tab. The second box is whether they can put salon products on a checkout — the sale still comes off your stock either way, so you settle up with a booth renter the way you already do.</p>';
    if(S.seats){
      var pl=S.seats.plan?S.seats.plan.charAt(0).toUpperCase()+S.seats.plan.slice(1):'';
      h+='<p class="hint">'+(S.seats.limit===null
        ? '<b>'+S.seats.used+'</b> seat'+(S.seats.used===1?'':'s')+' used · '+esc(pl)+' plan · unlimited'
        : '<b>'+S.seats.used+' of '+S.seats.limit+'</b> seats used · '+esc(pl)+' plan'
          +(S.seats.used>=S.seats.limit?' · <b>full</b> — remove someone or upgrade':''))+'</p>';
    }
    var team=S.team||[];
    if(!team.length){ h+=empty('⚬','No team members yet — add the first one above.'); }
    else{
      var removable=team.filter(function(u){ return u.role!=='admin' && !(me&&u.email===me.email); });
      if(removable.length) h+=bulkBar('staff');
      h+='<div class="lst">';
      team.forEach(function(u){
        var isSelf = me && u.email===me.email;
        var canRemove = u.role!=='admin' && !isSelf;
        h+='<div class="li static">'
         + (canRemove?'<input type="checkbox" class="bchk-staff" data-id="'+esc(u.email)+'" onclick="bulkSync(\'staff\')" style="margin-right:10px;flex:none">':'<span style="width:23px;flex:none"></span>')
         + '<div class="av">'+esc(initials(u.name))+'</div><div class="bd">'
         + '<div class="t1">'+esc(u.name)+(u.role==='admin'?' <span class="chip neut">Owner</span>':'')
         + (u.active?' <span class="chip live">Active</span>':' <span class="chip warnc">Invited</span>')+'</div>'
         + '<div class="t2">'+esc(u.email)+(u.phone?' · '+esc(u.phone):'')+'</div>'
         + (u.role==='admin'?'':'<div class="t2">'+payTypeNote(u)+' · '+sellNote(u)+'</div>')
         + '</div>'
         + '<div class="vacts">'
         + (u.role==='admin'?'':payTypePicker(u)+sellPicker(u))
         + (!u.active?'<button class="btn ghost sm" onclick="resendInvite(\''+esc(u.email)+'\',this)">Resend</button>':'')
         + (canRemove?'<button class="btn ghost sm" onclick="removeStylist(\''+esc(u.email)+'\',\''+esc(u.name)+'\')">Remove</button>':'')
         + '</div></div>';
      });
      h+='</div>';
    }
    return h+'</div>';
  };

  VIEWS.payments=function(){
    var p=S.pay;
    var h='<div class="card"><h2>Deposits &amp; no-shows</h2>'
     + '<p class="sub">Ask for a deposit when someone books, so a no-show costs them instead of you. The money goes straight into your own Stripe account. Stripe charges its standard processing fee on card payments; Salon Vine never touches the money and adds no fee of its own.</p>';
    if(!p){ return h+empty('$','Loading…')+'</div>'; }

    if(!p.planAllows){
      h+='<p class="hint">Deposits come with <b>Studio Pro</b>. Your booking page keeps working exactly as it does now — this just adds the part that protects your time.</p>'
       + '<button class="btn" onclick="upgradePlan()">See Studio Pro</button>';
    } else if(!p.connected){
      h+='<p class="hint"><b>Connecting Stripe switches on:</b></p>'
       + '<ul style="margin:4px 0 12px 18px;padding:0;line-height:1.7;font-size:14px">'
       + '<li>Deposits when clients book — a set amount or a %, per service if you like</li>'
       + '<li>A saved card to hold bookings, and a one-tap no-show / late-cancel fee</li>'
       + '<li>Card checkout at the desk — typed in, paid on the client\'s phone, or on a countertop card reader</li>'
       + '<li>Optional: the client pays the card fee at checkout</li></ul>'
       + '<p class="hint">Stripe handles the signup and the payouts. It takes a few minutes and you’ll need your bank details and a photo ID — that goes to Stripe, not to us. Card payments carry Stripe\'s standard processing fee.</p>'
       + '<button class="btn" id="payConnectBtn" onclick="doConnect(this)">Connect Stripe</button><p class="msg" id="payMsg"></p>';
    } else if(!p.chargesEnabled){
      h+='<p class="hint">Stripe still needs a few details before you can take payments. Pick up where you left off — it saves your progress.</p>'
       + '<button class="btn" id="payConnectBtn" onclick="doConnect(this)">Finish Stripe setup</button><p class="msg" id="payMsg"></p>';
    } else {
      var win=(p.cancelWindowHours===undefined?24:p.cancelWindowHours);
      var winOpts=[0,2,4,12,24,48,72].map(function(hh){ return '<option value="'+hh+'"'+(hh===win?' selected':'')+'>'+(hh?hh+' hours before':'Any time (no deadline)')+'</option>'; }).join('');
      var nPer=Object.keys(p.serviceDeposits||{}).length;
      h+='<h3 style="margin:18px 0 6px;font-size:1rem">Deposit</h3>'
       + '<div class="fld"><label class="chkrow"><input type="checkbox" id="pay-enabled" '+(p.depositEnabled?'checked':'')+'> Ask for a deposit on every service</label></div>'
       + '<div class="fld"><label for="pay-type">Deposit type</label><select id="pay-type" onchange="syncAmt()">'
       + '<option value="fixed"'+(p.depositType!=='percent'?' selected':'')+'>A set amount</option>'
       + '<option value="percent"'+(p.depositType==='percent'?' selected':'')+'>A percentage of the service</option></select></div>'
       + '<div class="fld"><label for="pay-amount" id="pay-amount-lbl">'+(p.depositType==='percent'?'Percentage of the service (%)':'Amount ($)')+'</label>'
       + '<input id="pay-amount" type="number" inputmode="decimal" min="0" step="1" value="'
       + (p.depositAmount?(p.depositType==='percent'?p.depositAmount:(p.depositAmount/100)):'')+'"></div>'
       + '<p class="hint">Want a different deposit for some services (or none)? Set it per service on the <a href="#" onclick="go(\'services\');return false">Services</a> screen'+(nPer?' — '+nPer+' service'+(nPer===1?' has':'s have')+' its own right now':'')+'.</p>'
       + '<h3 style="margin:18px 0 6px;font-size:1rem">No-shows &amp; late cancels</h3>'
       + '<div class="fld"><label for="pay-window">Free cancellation until</label><select id="pay-window">'+winOpts+'</select></div>'
       + '<div class="fld"><label class="chkrow"><input type="checkbox" id="pay-fee-on" '+(p.noShowFeeEnabled?'checked':'')+'> Charge a fee for a no-show or a late cancel</label></div>'
       + '<div class="fld"><label for="pay-fee">Fee ($)</label><input id="pay-fee" type="number" inputmode="decimal" min="0" step="1" value="'+(p.noShowFeeCents?(p.noShowFeeCents/100):'')+'"></div>'
       + '<div class="fld"><label for="pay-card">Card on file (for bookings with no deposit)</label><select id="pay-card">'
       + '<option value="optional"'+(p.cardOnFile!=='required'&&p.cardOnFile!=='off'?' selected':'')+'>Ask clients to save a card (optional)</option>'
       + '<option value="required"'+(p.cardOnFile==='required'?' selected':'')+'>Require a saved card to book</option>'
       + '<option value="off"'+(p.cardOnFile==='off'?' selected':'')+'>Don\'t ask for a card</option></select></div>'
       + '<p class="hint">You\'re never charged automatically. If someone no-shows or cancels late, open the appointment and tap <b>Charge no-show fee</b> — you confirm the amount first. A deposit they already paid counts toward the fee. Cancel before the deadline and their deposit goes back to them by itself.</p>'
       + '<h3 style="margin:18px 0 6px;font-size:1rem">Card fee at checkout</h3>'
       + '<div class="fld"><label class="chkrow"><input type="checkbox" id="pay-passfee" '+(p.passCardFee?'checked':'')+'> Client pays the card fee at checkout (adds a “Card processing fee” line, never more than 3%)</label></div>'
       + '<p class="hint">Off = you cover Stripe\'s fee, the way most salons do. On = it\'s added to the client\'s total so you keep the full amount. Before turning it on: card-network rules don\'t allow a fee on debit cards, a few states limit card surcharges, and you should tell clients up front (a sign at the desk). Cash sales never get a fee.</p>'
       + '<button class="btn" onclick="savePayments(this)">Save</button><p class="msg" id="payMsg"></p>'
       + '<p class="hint">Payouts land in your bank automatically. Every sale and deposit shows in the Sales list below.</p>';
    }
    h+='</div>';

    /* ----- Card reader (countertop, internet-connected) ----- */
    if(me && me.role==='admin' && p && p.chargesEnabled){
      if(S.readers===undefined) loadReaders();
      var rl=S.readers||[];
      h+='<div class="card"><h2>Card reader</h2>'
       + '<p class="sub">Take tap, chip and swipe payments at the desk with a Stripe smart reader (BBPOS WisePOS&nbsp;E or Stripe Reader S700 — buy it from Stripe, it connects over Wi-Fi). Once it\'s added, Checkout shows <b>Charge on card reader</b>.</p>'
       + (S.readers===undefined?empty('$','Loading…'):(rl.length?'<div class="lst">'+rl.map(function(rd){
            return '<div class="li static"><div class="bd"><div class="t1">'+esc(rd.label)+' <span class="chip '+(rd.status==='online'?'live':'warnc')+'">'+esc(rd.status||'unknown')+'</span></div><div class="t2">'+esc(rd.device||'')+'</div></div>'
              + '<div class="vacts"><button class="btn ghost sm" onclick="readerRemove(\''+esc(rd.id)+'\')">Remove</button></div></div>';
          }).join('')+'</div>':'<p class="hint">No reader yet.</p>'))
       + '<details style="margin-top:10px"'+(rl.length?'':' open')+'><summary style="cursor:pointer;font-weight:600">Add a reader</summary>'
       + '<p class="hint">On the reader: Settings → Generate pairing code. Type that code here.</p>'
       + '<div class="frow"><div class="fld"><label for="rd-code">Pairing code</label><input id="rd-code" placeholder="e.g. sepia-cerulean-aardvark" autocomplete="off"></div>'
       + '<div class="fld"><label for="rd-label">Name</label><input id="rd-label" placeholder="Front desk"></div></div>'
       + '<p class="hint" style="margin-top:8px">Stripe asks once for where the reader is used:</p>'
       + '<div class="fld"><label for="rd-line1">Street address</label><input id="rd-line1" autocomplete="address-line1"></div>'
       + '<div class="frow"><div class="fld"><label for="rd-city">City</label><input id="rd-city" autocomplete="address-level2"></div>'
       + '<div class="fld" style="flex:0 0 80px"><label for="rd-state">State</label><input id="rd-state" maxlength="2" placeholder="MI" style="text-transform:uppercase"></div>'
       + '<div class="fld" style="flex:0 0 110px"><label for="rd-zip">ZIP</label><input id="rd-zip" inputmode="numeric" maxlength="10"></div></div>'
       + '<div class="vacts"><button class="btn" onclick="readerAdd(this)">Add reader</button></div><p class="msg" id="rdMsg"></p></details>'
       + '<p class="hint">Card payments on the reader carry Stripe\'s in-person processing rate. Tap to Pay on a phone needs an app-store app, which we don\'t have yet.</p></div>';
    }

    /* ----- No-show protection: every deposit, saved card and fee ----- */
    if(me && me.role==='admin' && p && p.chargesEnabled){
      h+='<div class="card"><h2>No-show protection</h2>'
       + '<p class="sub">Every booking that came with a deposit or a saved card. Tap one to charge, waive or refund.</p>';
      if(S.noshow===undefined){ h+=empty('$','Loading…'); }
      else if(!S.noshow.length){ h+=empty('$','Nothing yet — bookings with a deposit or a saved card show up here.'); }
      else {
        h+='<div class="salelist">'+S.noshow.slice(0,60).map(function(x){
          return '<div class="salerow" style="cursor:pointer" onclick="openBooking(\''+esc(x.id)+'\')">'
            + '<div class="salemain"><b>'+esc(x.client)+'</b> <span class="saledesc">'+esc(x.service||'')+'</span></div>'
            + '<div class="salemeta">'+esc(x.date||'')+' '+nsChips(x)+'</div></div>';
        }).join('')+'</div>';
      }
      h+='</div>';
    }

    /* ----- Sales: every charge on this salon's account, with refunds -----
       Owners never need the Stripe dashboard: the list and the refund
       button live here, and the server only ever talks to THIS salon's
       own account. */
    h+='<div class="card"><h2>Sales</h2>'
     + '<p class="sub">Every payment your salon has taken — checkout sales and booking deposits. Refunds go back to the client\'s card in 5–10 days.</p>';
    if(S.sales===undefined){
      h+=empty('$','Loading your sales…');
    } else if(!S.sales.length){
      h+=empty('$','No sales yet — your first checkout or deposit will show up here.');
    } else {
      h+='<div class="salelist">'+S.sales.map(function(x){
        var d=new Date(x.created);
        var when=d.toLocaleDateString(undefined,{month:'short',day:'numeric'})+' '
                +d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
        var state = x.refunded ? '<span class="chip mock">Refunded</span>'
                  : (x.status==='succeeded' ? '<span class="chip live">Paid</span>'
                  : '<span class="chip warnc">'+esc(x.status)+'</span>');
        var act='';
        if(x.cash){ state='<span class="chip live">'+(x.method==='other'?'Paid — other':'Paid — cash')+'</span>'; }
        if(!x.cash && !x.refunded && x.status==='succeeded' && me && me.role==='admin'){
          act='<button class="btn ghost sm" onclick="askRefund(\''+esc(x.id)+'\','+x.amountCents+',\''+esc(x.description).replace(/'/g,'')+'\')">Refund</button>';
        }
        return '<div class="salerow">'
          + '<div class="salemain"><b>'+centsFmt(x.amountCents)+'</b> <span class="saledesc">'+esc(x.description)+'</span></div>'
          + '<div class="salemeta">'+esc(when)+' '+state+' '+act+'</div>'
          + '</div>';
      }).join('')+'</div>';
      if(S.salesMore){
        h+='<button class="btn ghost" onclick="moreSales(this)">Show older sales</button>';
      }
    }
    h+='<p class="msg" id="salesMsg"></p></div>';
    return h;
  };

  function loadSales(after){
    var q='pos-history?slug='+encodeURIComponent(slug);
    if(after) q+='&starting_after='+encodeURIComponent(after);
    return api(q).then(function(r){
      if(r.status===200&&r.data.ok){
        S.sales=(after&&S.sales?S.sales:[]).concat(r.data.sales||[]);
        S.salesMore=Boolean(r.data.hasMore);
      } else if(S.sales===undefined){
        S.sales=[]; S.salesMore=false;
      }
      if(S.route==='payments'||S.route==='insights') render();
    });
  }
  window.moreSales=function(btn){
    btn.disabled=true; btn.textContent='Loading…';
    var last=S.sales&&S.sales.length?S.sales[S.sales.length-1].id:'';
    loadSales(last);
  };
  window.askRefund=function(chargeId,amountCents,desc){
    openModal('<h3>Refund this sale?</h3>'
      + '<p class="msub">'+centsFmt(amountCents)+' — '+esc(desc||'Payment')+'<br>'
      + 'The full amount goes back to the client\'s card in 5–10 days. This cannot be undone.</p>'
      + '<div class="mact"><button class="btn danger" onclick="doRefund(this,\''+esc(chargeId)+'\')">Refund '+centsFmt(amountCents)+'</button>'
      + '<button class="btn ghost" onclick="closeModal()">Keep the sale</button></div>'
      + '<p class="msg" id="refundMsg"></p>');
  };
  window.doRefund=function(btn,chargeId){
    btn.disabled=true; btn.textContent='Refunding…';
    api('pos-refund','POST',{slug:slug,chargeId:chargeId}).then(function(r){
      if(r.status===200&&r.data.ok){
        closeModal();
        toast('Refunded — money is on its way back','ok');
        S.sales=undefined; loadSales();
      } else {
        btn.disabled=false; btn.textContent='Try again';
        msg('refundMsg',r.data.error||'Could not issue the refund.');
      }
    });
  };
  window.syncAmt=function(){
    var pct=$('pay-type').value==='percent';
    $('pay-amount-lbl').textContent=pct?'Percentage of the service (%)':'Amount ($)';
    $('pay-amount').setAttribute('max',pct?'100':'1000');
  };

  VIEWS.billing=function(){
    var b=S.billing;
    var h='<div class="card"><h2>SalonVine subscription</h2><p class="sub">30 days free, then your plan’s monthly price. Cancel any time. Change the card, plan or billing email on Stripe\'s billing page below — a new owner puts their own card there and the plan carries on with no gap.</p>';
    if(b===undefined){ return h+empty('⚑','Loading…')+'</div>'; }
    var planKey=String((S.pay&&S.pay.plan)||S.salon.plan||'').toLowerCase();
    var planLabel={studio:'Studio',pro:'Studio Pro',elite:'Studio Elite'}[planKey]||'—';
    var planPrice={studio:'$19/month',pro:'$39/month',elite:'$59/month'}[planKey]||'';
    if(b && (b.status==='comped')){
      return '<div class="card"><h2>SalonVine subscription</h2>'
       + '<div class="fgrid"><dt>Plan</dt><dd>'+esc(planLabel)+'</dd>'
       + '<dt>Price</dt><dd><span class="chip live">Free forever'+(b.promo?' ('+esc(b.promo)+')':'')+'</span></dd></div>'
       + '<p class="hint">Your promo code covers SalonVine for good — no card needed and nothing will ever be charged.</p></div>';
    }
    if(!b){
      h+='<div class="fgrid"><dt>Plan</dt><dd>'+esc(planLabel)+(planPrice?' — '+esc(planPrice)+' after 30 days free':'')+'</dd></div>'
       + '<p class="hint">'+esc(S.salon.name)+' is live. Add a card to start your 30 days free — nothing is charged until day 31, and cancelling before then costs you nothing.</p>'
       + '<div class="vacts"><button class="btn" onclick="startTrial(this)">Start free trial</button></div>'
       + (me&&me.role==='admin'?'<div class="frow" style="margin-top:14px"><div class="fld"><label for="promo-code">Have a promo code?</label><input id="promo-code" autocomplete="off" style="text-transform:uppercase" placeholder="e.g. FRIENDSFREE"></div></div>'
       + '<div class="vacts"><button class="btn ghost" onclick="redeemPromo(this)">Apply code</button></div><p class="msg" id="promoMsg"></p>':'');
    } else {
      var st=String(b.status||'');
      var cls = st==='active'||st==='trialing' ? 'live' : st==='past_due' ? 'critc' : 'neut';
      h+='<div class="fgrid"><dt>Status</dt><dd><span class="chip '+cls+'">'+esc(st||'unknown')+'</span></dd>'
       + '<dt>Plan</dt><dd>'+esc((S.pay&&S.pay.plan)||S.salon.plan||'—')+'</dd></div>';
      if(st==='past_due'){
        h+='<p class="hint">Your last payment did not go through. Update your card to keep your booking site and portal running.</p>';
      }
      h+='<div class="vacts"><button class="btn" onclick="openBillingPortal(this)">Manage billing</button></div>'
       + '<p class="hint">Card, plan changes and invoices all live in the Stripe billing portal.</p>';
    }
    return h+'</div>';
  };

  /* ---------------- calendar (time grid, like GlossGenius) ----------------
     Day view: one column per team member, appointments drawn as blocks on a
     6am–9pm time grid. Week view: seven day columns. Month view: a wall
     calendar. List view: the old upcoming / past list. Tap an empty slot to
     add an appointment or block time off; tap a block to act on it. */
  var CAL_START=6*60, CAL_END=21*60, CAL_PX=1.4;          /* px per minute */
  /* The grid shows opening hours plus an hour either side (and stretches
     for anything booked outside them), instead of a fixed 6am–9pm. */
  function calFitRange(){
    var sh=((S.calx&&S.calx.salonHours)||[]).filter(function(h){return !h.closed&&h.opens&&h.closes;});
    var toMin=function(t){ var m=/^(\d{1,2}):(\d{2})/.exec(String(t||'')); return m?(+m[1])*60+(+m[2]):null; };
    var lo=null, hi=null;
    sh.forEach(function(h){ var a=toMin(h.opens), b=toMin(h.closes); if(a!=null&&(lo==null||a<lo)) lo=a; if(b!=null&&(hi==null||b>hi)) hi=b; });
    (S.bookings||[]).forEach(function(b){
      if(!b.startsAt) return; var d=new Date(b.startsAt), e=new Date(b.endsAt||b.startsAt);
      var a=d.getHours()*60+d.getMinutes(), z=e.getHours()*60+e.getMinutes()||a+30;
      if(lo==null||a<lo) lo=a; if(hi==null||z>hi) hi=z;
    });
    if(lo==null||hi==null){ CAL_START=8*60; CAL_END=19*60; return; }
    CAL_START=Math.max(0,Math.floor((lo-60)/60)*60); CAL_END=Math.min(24*60,Math.ceil((hi+60)/60)*60);
    if(CAL_END-CAL_START<6*60) CAL_END=Math.min(24*60,CAL_START+6*60);
  }
  function calState(){
    if(!S.cal){ var d=new Date(); d.setHours(0,0,0,0); S.cal={mode:'day',date:d.getTime(),staff:'all'}; }
    return S.cal;
  }
  function calDay(ms){ var d=new Date(ms); d.setHours(0,0,0,0); return d.getTime(); }
  function calFmtT(min){ var h=Math.floor(min/60), m=min%60, ap=h>=12?'pm':'am'; h=h%12||12; return h+(m?':'+(m<10?'0':'')+m:'')+ap; }
  function calISO(ms){ var d=new Date(ms); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
  function calHM(min){ return String(Math.floor(min/60)).padStart(2,'0')+':'+String(min%60).padStart(2,'0'); }
  function calStatusCls(b){
    var st=String(b.status||'new').toLowerCase();
    return st==='new'?'req':st==='done'?'done':st==='canceled'?'cxl':'ok';
  }
  /* team members: the stylist table when we have it, else whoever has bookings */
  function calStaff(){
    var out=[], seen={};
    ((S.calx&&S.calx.stylists)||[]).forEach(function(t){ var n=String(t.name||'').trim(); if(n&&!seen[n]){ seen[n]=1; out.push({id:t.id,name:n,invited:!!t.invited}); } });
    out.sort(function(a,b){ return (a.invited?1:0)-(b.invited?1:0); });
    (S.bookings||[]).forEach(function(b){ var n=String(b.stylist||'').trim(); if(n&&!seen[n]){ seen[n]=1; out.push({id:null,name:n}); } });
    if(!out.length) out.push({id:null,name:me&&me.name?me.name:'Team'});
    return out;
  }
  function calOffFor(name, dayMs){
    var x=S.calx||{}, list=[], dayEnd=dayMs+86400000;
    (x.closures||[]).concat((x.timeOff||[]).filter(function(t){return !name||t.stylist===name;})).forEach(function(t){
      var s=Date.parse(t.startsAt), e=Date.parse(t.endsAt);
      if(e>dayMs && s<dayEnd) list.push(t);
    });
    return list;
  }
  function calOffBlocks(list, dayMs){
    return list.map(function(t){
      var s=Math.max(CAL_START,(Date.parse(t.startsAt)-dayMs)/60000), e=Math.min(CAL_END,(Date.parse(t.endsAt)-dayMs)/60000);
      if(e<=s) return '';
      var lab=t.kind==='salon'?'Salon closed':'Time off';
      return '<button class="caloff" style="top:'+((s-CAL_START)*CAL_PX)+'px;height:'+((e-s)*CAL_PX-2)+'px" onclick="openTimeOff(\''+esc(t.id)+'\',\''+esc(t.kind)+'\')" title="'+esc(lab+(t.reason?' · '+t.reason:''))+'"><span>'+esc(lab)+(t.reason?' · '+esc(t.reason):'')+'</span></button>';
    }).join('');
  }
  /* blocks for one column, side by side when two overlap */
  function calBlocks(list, dayMs){
    var out=[];
    list.forEach(function(b){
      var s=new Date(b.startsAt), e=b.endsAt?new Date(b.endsAt):new Date(s.getTime()+60*60000);
      var sm=(s.getHours()*60+s.getMinutes()), em=(e.getTime()-dayMs)/60000;
      if(calDay(s.getTime())!==dayMs) sm=0;
      sm=Math.max(CAL_START,sm); em=Math.min(CAL_END,Math.max(em,sm+15));
      if(em<=CAL_START||sm>=CAL_END) return;
      out.push({b:b,s:sm,e:em,lane:0,lanes:1});
    });
    out.sort(function(a,b){return a.s-b.s;});
    for(var i=0;i<out.length;i++){
      var used={};
      for(var j=0;j<i;j++){ if(out[j].e>out[i].s && out[j].s<out[i].e) used[out[j].lane]=1; }
      var l=0; while(used[l]) l++; out[i].lane=l;
    }
    for(var k=0;k<out.length;k++){ var mx=out[k].lane+1;
      for(var q=0;q<out.length;q++){ if(q!==k && out[q].e>out[k].s && out[q].s<out[k].e) mx=Math.max(mx,out[q].lane+1); }
      out[k].lanes=mx; }
    return out.map(function(x){
      var b=x.b, w=100/x.lanes, left=x.lane*w;
      var s=new Date(b.startsAt), e=b.endsAt?new Date(b.endsAt):null;
      var when=calFmtT(s.getHours()*60+s.getMinutes())+(e?' – '+calFmtT(e.getHours()*60+e.getMinutes()):'');
      return '<button class="calblk '+calStatusCls(b)+(calState().highlight===b.id?' hi':'')+'" style="top:'+((x.s-CAL_START)*CAL_PX)+'px;height:'+((x.e-x.s)*CAL_PX-2)+'px;left:'+left+'%;width:calc('+w+'% - 3px)" onclick="event.stopPropagation();openBooking(\''+esc(b.id)+'\')" title="'+esc(when+' · '+(b.name||'Client')+' · '+(b.service||''))+'">'
        + '<span class="cbt">'+esc(when)+'</span><span class="cbn">'+esc(b.name||'Client')+'</span><span class="cbs">'+esc(b.service||'')+'</span></button>';
    }).join('');
  }
  function calGridCols(cols){
    /* cols: [{head, blocks(html), today, day(ms), staff(name)}] */
    var hours='';
    for(var m=CAL_START;m<CAL_END;m+=60) hours+='<div class="calh" style="top:'+((m-CAL_START)*CAL_PX)+'px'+(m===CAL_START?';transform:none':'')+'">'+calFmtT(m)+'</div>';
    var lines='';
    for(var m2=CAL_START;m2<=CAL_END;m2+=30) lines+='<div class="calln'+(m2%60?' half':'')+'" style="top:'+((m2-CAL_START)*CAL_PX)+'px"></div>';
    var h='<div class="calwrap"><div class="calgrid" style="grid-template-columns:56px repeat('+cols.length+',minmax(150px,1fr))">'
      + '<div class="calcorner"></div>'+cols.map(function(c){return '<div class="calhead'+(c.today?' today':'')+'">'+c.head+'</div>';}).join('')
      + '<div class="caltimes" style="height:'+((CAL_END-CAL_START)*CAL_PX)+'px">'+hours+'</div>'
      + cols.map(function(c){return '<div class="calcol'+(c.today?' today':'')+'" style="height:'+((CAL_END-CAL_START)*CAL_PX)+'px" data-day="'+c.day+'" data-staff="'+esc(c.staff||'')+'" onclick="calSlotClick(event,this)" title="Tap an empty spot to add">'+lines+c.blocks+'</div>';}).join('')
      + '</div></div>';
    return h;
  }
  function calNowLine(dayMs){
    var n=new Date(); if(calDay(n.getTime())!==dayMs) return '';
    var m=n.getHours()*60+n.getMinutes(); if(m<CAL_START||m>CAL_END) return '';
    return '<div class="calnow" style="top:'+((m-CAL_START)*CAL_PX)+'px"></div>';
  }
  window.calSlotClick=function(ev,col){
    if(ev.target!==col && !ev.target.classList.contains('calln')) return;   /* a block handled it */
    var rect=col.getBoundingClientRect(), y=ev.clientY-rect.top;
    var min=CAL_START+Math.floor(y/CAL_PX/15)*15;
    openCalAdd({day:Number(col.getAttribute('data-day')), min:min, staff:col.getAttribute('data-staff')||''});
  };
  VIEWS.calendar=function(){
    calFitRange();
    var c=calState(), all=(S.bookings||[]).filter(function(b){return b&&b.startsAt&&String(b.status||'').toLowerCase()!=='canceled';});
    var staff=calStaff(), names=staff.map(function(x){return x.name;});
    var d=new Date(c.date), today=calDay(Date.now());
    var title = c.mode==='week'
      ? (function(){ var s=new Date(c.date); s.setDate(s.getDate()-s.getDay()); var e=new Date(s); e.setDate(e.getDate()+6);
          return s.toLocaleDateString(undefined,{month:'short',day:'numeric'})+' – '+e.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}); })()
      : c.mode==='month' ? d.toLocaleDateString(undefined,{month:'long',year:'numeric'})
      : d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'});
    var reqs=(S.bookings||[]).filter(function(b){return String(b.status||'new').toLowerCase()==='new';}).length;
    var h='<div class="card calcard"><div class="calbar">'
      + '<div class="calnav"><button class="btn ghost sm" onclick="calMove(-1)" aria-label="Back">‹</button>'
      + '<button class="btn ghost sm" onclick="calToday()">Today</button>'
      + '<button class="btn ghost sm" onclick="calMove(1)" aria-label="Forward">›</button>'
      + '<b class="caltitle">'+esc(title)+'</b></div>'
      + '<div class="calnav"><div class="seg">'
      + '<button class="'+(c.mode==='day'?'on':'')+'" onclick="calMode(\'day\')">Day</button>'
      + '<button class="'+(c.mode==='week'?'on':'')+'" onclick="calMode(\'week\')">Week</button>'
      + '<button class="'+(c.mode==='month'?'on':'')+'" onclick="calMode(\'month\')">Month</button>'
      + '<button class="'+(c.mode==='list'?'on':'')+'" onclick="calMode(\'list\')">List'+(reqs?' <span class="cnt">'+reqs+'</span>':'')+'</button></div>'
      + (names.length>1?'<select class="calsel" onchange="calStaffPick(this.value)"><option value="all"'+(c.staff==='all'?' selected':'')+'>All team members</option>'
          + names.map(function(n){return '<option value="'+esc(n)+'"'+(c.staff===n?' selected':'')+'>'+esc(n)+'</option>';}).join('')+'</select>':'')
      + '<button class="btn sm" onclick="openCalAdd({})">+ Add</button>'
      + '</div></div>'+calSearchBox();
    if(c.mode==='list') return h+calListBody()+'</div>';
    var shown = c.staff==='all' ? names : names.filter(function(n){return n===c.staff;});
    var mine = all.filter(function(b){ return c.staff==='all' || String(b.stylist||'').trim()===c.staff || !String(b.stylist||'').trim(); });
    if(c.mode==='month'){ return h+calMonthBody(mine)+'</div>'; }
    if(c.mode==='day'){
      var dayList=mine.filter(function(b){return calDay(new Date(b.startsAt).getTime())===c.date;});
      var cols=shown.map(function(n){
        var list=dayList.filter(function(b){return String(b.stylist||'').trim()===n;});
        return {head:'<span class="calav">'+esc(initials(n))+'</span><span>'+esc(n)+'</span><small>'+list.length+'</small>', blocks:calOffBlocks(calOffFor(n,c.date),c.date)+calBlocks(list,c.date)+calNowLine(c.date), today:c.date===today, day:c.date, staff:n};
      });
      var loose=dayList.filter(function(b){return !String(b.stylist||'').trim();});
      if(loose.length) cols.push({head:'<span class="calav">?</span><span>Unassigned</span><small>'+loose.length+'</small>', blocks:calBlocks(loose,c.date), today:false, day:c.date, staff:''});
      if(!dayList.length) h+='<p class="hint" style="margin:0 0 8px">Nothing booked this day'+(c.staff!=='all'?' for '+esc(c.staff):'')+'. Tap an empty spot to add something.</p>';
      h+=calGridCols(cols);
    } else {
      var s0=new Date(c.date); s0.setDate(s0.getDate()-s0.getDay());
      var cols2=[];
      for(var i=0;i<7;i++){
        var dm=new Date(s0); dm.setDate(dm.getDate()+i); var dayMs=dm.getTime();
        var list=mine.filter(function(b){return calDay(new Date(b.startsAt).getTime())===dayMs;});
        var off=c.staff==='all'?calOffFor(null,dayMs).filter(function(t){return t.kind==='salon';}):calOffFor(c.staff,dayMs);
        cols2.push({head:'<span>'+esc(dm.toLocaleDateString(undefined,{weekday:'short'}))+'</span><b>'+dm.getDate()+'</b><small>'+list.length+'</small>', blocks:calOffBlocks(off,dayMs)+calBlocks(list,dayMs)+calNowLine(dayMs), today:dayMs===today, day:dayMs, staff:c.staff==='all'?'':c.staff});
      }
      h+=calGridCols(cols2);
    }
    return h+'<p class="hint" style="margin:10px 0 0">Tap an appointment to confirm, check out, complete or cancel it. Tap an empty spot to add an appointment or time off.</p></div>';
  };
  function calMonthBody(mine){
    var c=calState(), d=new Date(c.date), today=calDay(Date.now());
    var first=new Date(d.getFullYear(),d.getMonth(),1), start=new Date(first); start.setDate(1-first.getDay());
    var h='<div class="calmonth"><div class="cmhead">'+['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(function(x){return '<div>'+x+'</div>';}).join('')+'</div><div class="cmgrid">';
    for(var i=0;i<42;i++){
      var dm=new Date(start); dm.setDate(dm.getDate()+i); var dayMs=dm.getTime();
      if(i===35 && dm.getMonth()!==d.getMonth()) break;
      var list=mine.filter(function(b){return calDay(new Date(b.startsAt).getTime())===dayMs;}).sort(function(a,b){return new Date(a.startsAt)-new Date(b.startsAt);});
      var off=calOffFor(c.staff==='all'?null:c.staff,dayMs);
      var cls='cmday'+(dm.getMonth()!==d.getMonth()?' other':'')+(dayMs===today?' today':'');
      h+='<div class="'+cls+'" onclick="calOpenDay('+dayMs+')"><div class="cmn">'+dm.getDate()+'</div>';
      if(off.length) h+='<div class="cmoff">'+esc(off.some(function(t){return t.kind==='salon';})?'Closed':'Time off')+'</div>';
      list.slice(0,3).forEach(function(b){ var s=new Date(b.startsAt);
        h+='<div class="cmb '+calStatusCls(b)+(calState().highlight===b.id?' hi':'')+'" onclick="event.stopPropagation();openBooking(\''+esc(b.id)+'\')"><b>'+esc(calFmtT(s.getHours()*60+s.getMinutes()))+'</b> '+esc(b.name||'Client')+'</div>'; });
      if(list.length>3) h+='<div class="cmmore">+'+(list.length-3)+' more</div>';
      h+='</div>';
    }
    return h+'</div></div>';
  }
  function calListBody(){
    var up=[],past=[];
    S.bookings.forEach(function(b){
      var s=String(b.status||'').toLowerCase();
      (s==='done'||s==='canceled'?past:up).push(b);
    });
    var list = S.tab==='past'?past:up;
    var h='<div class="rowbtw" style="margin-top:10px"><p class="sub" style="margin:0">Tap any booking to confirm, complete or cancel.</p>'
     + '<div class="seg"><button class="'+(S.tab==='upcoming'?'on':'')+'" onclick="setTab(\'upcoming\')">Upcoming ('+up.length+')</button>'
     + '<button class="'+(S.tab==='past'?'on':'')+'" onclick="setTab(\'past\')">Past ('+past.length+')</button></div></div>';
    h+= list.length ? '<div class="lst">'+list.map(bookingRow).join('')+'</div>'
                    : empty('✓', S.tab==='past'?'Nothing here yet.':'No upcoming bookings.');
    return h;
  }
  /* jump the calendar to one appointment and light it up */
  window.calJumpTo=function(id, startsAt){
    var c=calState(); c.date=calDay(new Date(startsAt).getTime()); c.mode='day'; c.staff='all'; c.highlight=id; c.q=''; S.route='calendar';
    render();
    setTimeout(function(){ var el=document.querySelector('.calblk.hi'); if(el) el.scrollIntoView({behavior:'smooth',block:'center'}); },50);
  };
  /* search across everything loaded (60 days back onward) by client, phone, email, stylist or service */
  function calSearchBox(){
    var c=calState();
    return '<div class="calsearch"><input type="search" id="calq" placeholder="Search a client, phone, stylist or service…" value="'+esc(c.q||'')+'" oninput="calSearch(this.value)" autocomplete="off">'
      + (c.q?'<div class="calres" id="calres">'+calSearchResults(c.q)+'</div>':'')+'</div>';
  }
  function calSearchResults(q){
    q=String(q||'').toLowerCase().trim(); if(q.length<2) return '<p class="hint" style="margin:8px">Keep typing…</p>';
    var digits=q.replace(/\D/g,'');
    var hits=(S.bookings||[]).filter(function(b){
      var hay=[b.name,b.email,b.stylist,b.service].join(' ').toLowerCase();
      return hay.indexOf(q)>=0 || (digits.length>=4 && String(b.phone||'').replace(/\D/g,'').indexOf(digits)>=0);
    });
    if(!hits.length) return '<p class="hint" style="margin:8px">Nothing on the calendar matches. Older visits are under <a href="#" onclick="go(\'clients\');return false">Clients</a>.</p>';
    var now=Date.now();
    var up=hits.filter(function(b){return b.startsAt&&new Date(b.startsAt).getTime()>=now&&String(b.status||'').toLowerCase()!=='canceled';}).sort(function(a,b){return new Date(a.startsAt)-new Date(b.startsAt);});
    var past=hits.filter(function(b){return up.indexOf(b)<0;}).sort(function(a,b){return new Date(b.startsAt)-new Date(a.startsAt);});
    var row=function(b){ var st=String(b.status||'new').toLowerCase(); var cls=st==='new'?'warnc':st==='done'?'neut':st==='canceled'?'mock':'live';
      return '<button class="li" onclick="calJumpTo(\''+esc(b.id)+'\',\''+esc(b.startsAt)+'\')"><div class="av">'+esc(initials(b.name))+'</div><div class="bd"><div class="t1">'+esc(b.name||'Client')+' <span class="chip '+cls+'">'+esc(st)+'</span></div><div class="t2">'+esc(cliWhenT(b.startsAt))+' · '+esc(b.service||'Appointment')+(b.stylist?' · '+esc(b.stylist):'')+'</div></div></button>'; };
    var names={}; hits.forEach(function(b){ if(b.clientId) names[b.clientId]=b.name; });
    var ids=Object.keys(names);
    var h='';
    if(ids.length===1 && me&&me.role==='admin') h+='<p class="hint" style="margin:6px 8px"><a href="#" onclick="openClient(\''+esc(ids[0])+'\');return false">Open '+esc(names[ids[0]])+'\'s full history ›</a></p>';
    h+='<div class="calresh">Upcoming ('+up.length+')</div>'+(up.length?'<div class="lst">'+up.slice(0,20).map(row).join('')+'</div>':'<p class="hint" style="margin:4px 8px">Nothing booked ahead.</p>');
    h+='<div class="calresh">Past ('+past.length+')</div>'+(past.length?'<div class="lst">'+past.slice(0,20).map(row).join('')+'</div>':'<p class="hint" style="margin:4px 8px">No recent visits on the calendar.</p>');
    return h;
  }
  window.calSearch=function(v){ var c=calState(); c.q=v; var box=document.querySelector('.calsearch'); if(!box) return; var res=document.getElementById('calres'); if(!v){ if(res) res.remove(); return; } if(!res){ res=document.createElement('div'); res.className='calres'; res.id='calres'; box.appendChild(res); } res.innerHTML=calSearchResults(v); };
  window.calMove=function(n){ var c=calState(), d=new Date(c.date);
    if(c.mode==='month'){ d.setDate(1); d.setMonth(d.getMonth()+n); } else d.setDate(d.getDate()+n*(c.mode==='week'?7:1));
    c.date=d.getTime(); render(); };
  window.calToday=function(){ calState().date=calDay(Date.now()); render(); };
  window.calMode=function(m){ calState().mode=m; render(); };
  window.calStaffPick=function(v){ calState().staff=v; render(); };
  window.calOpenDay=function(ms){ var c=calState(); c.date=ms; c.mode='day'; render(); };
  window.setTab=function(t){ S.tab=t; render(); };

  /* ---- add an appointment / time off ---- */
  function calSvcOpts(){
    var svcs=(S.calx&&S.calx.services)||[];
    if(!svcs.length) return '<p class="msub">No services set up yet — the appointment will be saved without one.</p>';
    var cat='', h='<div class="svclist">';
    svcs.forEach(function(sv){
      if(sv.category!==cat){ cat=sv.category; if(cat) h+='<div class="svccat">'+esc(cat)+'</div>'; }
      h+='<label class="svcopt"><input type="checkbox" class="svcchk" value="'+esc(sv.id)+'" data-min="'+sv.minutes+'" onchange="calSumMinutes()"> <span>'+esc(sv.name)+'</span><small>'+sv.minutes+' min · $'+(sv.priceCents/100).toFixed(2).replace(/\.00$/,'')+'</small></label>';
    });
    return h+'</div>';
  }
  window.calSumMinutes=function(){
    var sum=0; document.querySelectorAll('.svcchk:checked').forEach(function(x){ sum+=Number(x.getAttribute('data-min'))||0; });
    var el=$('ca-min'); if(el && sum) el.value=sum;
  };
  window.openCalAdd=function(pre){
    pre=pre||{};
    var c=calState(), day=pre.day||c.date;
    var staff=calStaff().filter(function(x){return x.id;});
    var picked=pre.staff||(c.staff!=='all'?c.staff:'');
    /* default to someone who can actually take it: me if I'm on the team, else the first accepted person */
    if(!picked){ var mine=staff.filter(function(x){return !x.invited&&me&&String(x.name).toLowerCase()===String(me.name||'').toLowerCase();})[0];
      var first=staff.filter(function(x){return !x.invited;})[0]; picked=(mine||first||staff[0]||{}).name||''; }
    /* default time: the spot that was tapped; else the next quarter hour today; else opening time */
    var min=pre.min;
    if(min==null){
      var sh=((S.calx&&S.calx.salonHours)||[]).filter(function(h){return h.weekday===new Date(day).getDay()&&!h.closed;})[0];
      var open=sh&&/^(\d{1,2}):(\d{2})/.test(sh.opens)?(+sh.opens.slice(0,2))*60+(+sh.opens.slice(3,5)):9*60;
      min=open;
      if(calDay(Date.now())===calDay(day)){ var n=new Date(); min=Math.max(open,Math.ceil((n.getHours()*60+n.getMinutes())/15)*15); }
      min=Math.min(min,23*60);
    }
    var dmin=calISO(Date.now()-365*864e5), dmax=calISO(Date.now()+2*365*864e5);
    if(!S.calx){ loadCalExtra().then(function(){ openCalAdd(pre); }); return openModal('<h3>Add</h3><p class="msub">One second…</p>'); }
    var pc=pre.client||{};
    var h='<h3>Add to the calendar</h3>'
      + '<div class="seg" style="margin:6px 0 10px"><button class="on" id="ca-tab-appt" onclick="calAddTab(\'appt\')">Appointment</button><button id="ca-tab-off" onclick="calAddTab(\'off\')">Time off</button></div>'
      + '<div id="ca-appt">'
      + '<div class="fld"><label for="ca-sty">With</label><select id="ca-sty">'+staff.map(function(x){return '<option value="'+esc(x.id)+'"'+(x.name===picked?' selected':'')+(x.invited?' data-invited="1"':'')+'>'+esc(x.name)+(x.invited?' (invited — hasn\'t joined yet)':'')+'</option>';}).join('')+'</select></div>'
      + '<div class="frow"><div class="fld"><label for="ca-date">Date</label><input id="ca-date" type="date" min="'+dmin+'" max="'+dmax+'" value="'+calISO(day)+'"></div>'
      + '<div class="fld"><label for="ca-start">Start</label><input id="ca-start" type="time" step="300" value="'+calHM(min)+'"></div>'
      + '<div class="fld"><label for="ca-min">Minutes</label><input id="ca-min" type="number" min="5" step="5" value="60"></div></div>'
      + '<div class="fld"><label for="ca-name">Client name</label><input id="ca-name" placeholder="Walk-in" value="'+esc(pc.name||'')+'"></div>'
      + '<div class="frow"><div class="fld"><label for="ca-phone">Phone</label><input id="ca-phone" type="tel" value="'+esc(pc.phone||'')+'"></div><div class="fld"><label for="ca-email">Email</label><input id="ca-email" type="email" value="'+esc(pc.email||'')+'"></div></div>'
      + '<label>Services</label>'+calSvcOpts()
      + '<div class="fld"><label for="ca-note">Note</label><input id="ca-note" placeholder="Anything to remember"></div>'
      + '<label class="chkrow" style="margin-top:12px"><input type="checkbox" id="ca-notify"> Send the client a confirmation now and a reminder the day before (email / text). Leave off if they already get these from your old software.</label>'
      + '<div class="mact"><button class="btn" onclick="calAddSave(this)">Add appointment</button><button class="btn ghost" onclick="closeModal()">Cancel</button></div><p class="msg" id="caMsg"></p>'
      + '</div>'
      + '<div id="ca-off" class="hidden">'
      + '<div class="fld"><label for="co-sty">Who</label><select id="co-sty">'+staff.map(function(x){return '<option value="'+esc(x.id)+'"'+(x.name===picked?' selected':'')+'>'+esc(x.name)+'</option>';}).join('')+(me&&me.role==='admin'?'<option value="salon">— Whole salon closed —</option>':'')+'</select></div>'
      + '<label class="chkrow" style="margin-top:12px"><input type="checkbox" id="co-allday" checked onchange="calOffAllDay()"> All day</label>'
      + '<div class="frow"><div class="fld"><label for="co-from">From</label><input id="co-from" type="date" min="'+dmin+'" max="'+dmax+'" value="'+calISO(day)+'"></div><div class="fld co-time"><label for="co-fromt">Time</label><input id="co-fromt" type="time" step="300" value="'+calHM(min)+'"></div></div>'
      + '<div class="frow"><div class="fld"><label for="co-to">To</label><input id="co-to" type="date" min="'+dmin+'" max="'+dmax+'" value="'+calISO(day)+'"></div><div class="fld co-time"><label for="co-tot">Time</label><input id="co-tot" type="time" step="300" value="'+calHM(Math.min(min+60,23*60+55))+'"></div></div>'
      + '<div class="fld"><label for="co-reason">Reason (optional)</label><input id="co-reason" placeholder="Vacation, sick day, training…"></div>'
      + '<div class="mact"><button class="btn" onclick="calOffSave(this)">Block this time</button><button class="btn ghost" onclick="closeModal()">Cancel</button></div><p class="msg" id="coMsg"></p>'
      + '</div>';
    openModal(h);
    if(pre.off) calAddTab('off');
    calOffAllDay();
  };
  window.calAddTab=function(t){
    $('ca-appt').classList.toggle('hidden',t!=='appt'); $('ca-off').classList.toggle('hidden',t!=='off');
    $('ca-tab-appt').classList.toggle('on',t==='appt'); $('ca-tab-off').classList.toggle('on',t==='off');
  };
  window.calOffAllDay=function(){ var all=$('co-allday')&&$('co-allday').checked; document.querySelectorAll('.co-time').forEach(function(el){ el.classList.toggle('hidden',!!all); }); };
  function goodDate(v){ var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v||'')); if(!m) return false; var y=+m[1]; return y>=2000&&y<=2100&&!isNaN(new Date(v+'T00:00:00')); }
  window.calAddSave=function(btn,allowInvited){
    hideMsg('caMsg');
    if(!goodDate($('ca-date').value)) return msg('caMsg','That date doesn\'t look right — pick it from the calendar.');
    if(!$('ca-start').value) return msg('caMsg','Pick a start time.');
    btn.disabled=true;
    var ids=[]; document.querySelectorAll('.svcchk:checked').forEach(function(x){ ids.push(x.value); });
    api('calendar-edit','POST',{slug:slug,action:'add',stylistId:$('ca-sty').value,date:$('ca-date').value,start:$('ca-start').value,minutes:Number($('ca-min').value)||60,
      clientName:$('ca-name').value.trim(),phone:$('ca-phone').value.trim(),email:$('ca-email').value.trim(),serviceIds:ids,note:$('ca-note').value.trim(),notify:$('ca-notify').checked,allowInvited:!!allowInvited}).then(function(r){
      btn.disabled=false;
      if(r.data&&r.data.invited&&!allowInvited){
        if(confirm(r.data.error.replace(/ Book with.*$/,'')+'\n\nBook it with them anyway?')) return calAddSave(btn,true);
        return msg('caMsg','Pick someone who has joined, or book anyway.');
      }
      if(!(r.status===200&&r.data.ok)) return msg('caMsg',(r.data&&r.data.error)||'Could not add that.');
      closeModal(); toast(r.data.notified?'Added — confirmation sent':'Added','ok');
      var d=new Date($('ca-date').value+'T00:00:00'); if(!isNaN(d)) calState().date=d.getTime();
      loadBookings();
    });
  };
  window.calOffSave=function(btn){
    hideMsg('coMsg'); btn.disabled=true;
    var all=$('co-allday').checked, f=$('co-from').value, t=$('co-to').value||f;
    if(!goodDate(f)||!goodDate(t)){ btn.disabled=false; return msg('coMsg','Those dates don\'t look right — pick them from the calendar.'); }
    var from=new Date(f+'T'+(all?'00:00':$('co-fromt').value||'00:00')+':00'), to=new Date(t+'T'+(all?'23:59':$('co-tot').value||'23:59')+':00');
    if(isNaN(from)||isNaN(to)){ btn.disabled=false; return msg('coMsg','Pick the dates first.'); }
    api('calendar-edit','POST',{slug:slug,action:'timeoff',stylistId:$('co-sty').value,startsAt:from.toISOString(),endsAt:to.toISOString(),reason:$('co-reason').value.trim()}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('coMsg',(r.data&&r.data.error)||'Could not block that time.');
      closeModal(); toast('Time blocked off','ok');
      calState().date=calDay(from.getTime());
      loadCalExtra();
    });
  };
  window.openTimeOff=function(id,kind){
    var x=S.calx||{}, t=(kind==='salon'?x.closures:x.timeOff).filter(function(o){return String(o.id)===String(id);})[0];
    if(!t) return;
    var f=new Date(t.startsAt), e=new Date(t.endsAt);
    var fmt=function(d){ return d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'})+' '+d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}); };
    openModal('<h3>'+(kind==='salon'?'Salon closed':'Time off'+(t.stylist?' — '+esc(t.stylist):''))+'</h3><p class="msub">'+esc(fmt(f)+' → '+fmt(e))+(t.reason?' · '+esc(t.reason):'')+'</p>'
      + '<div class="mact"><button class="btn ghost danger" onclick="calOffDelete(\''+esc(id)+'\',\''+esc(kind)+'\')">Remove</button><button class="btn ghost" onclick="closeModal()">Close</button></div>');
  };
  window.calOffDelete=function(id,kind){
    api('calendar-edit','POST',{slug:slug,action:'timeoff-delete',id:id,kind:kind}).then(function(r){
      closeModal();
      if(!(r.status===200&&r.data.ok)) return toast((r.data&&r.data.error)||'Could not remove that','err');
      toast('Removed','ok'); loadCalExtra();
    });
  };
  function loadCalExtra(){
    return api('calendar-edit?slug='+encodeURIComponent(slug)).then(function(r){
      if(r.status===200&&r.data.ok) S.calx={stylists:r.data.stylists||[],services:r.data.services||[],timeOff:r.data.timeOff||[],closures:r.data.closures||[],salonHours:r.data.salonHours||[]};
      else if(!S.calx) S.calx={stylists:[],services:[],timeOff:[],closures:[],salonHours:[]};
      if(S.route==='calendar') render();
    });
  }
  window.loadCalExtra=loadCalExtra;

  /* ---------------- my profile (card on the booking site + the bookings switch) ----------------
     A stylist edits her own card: photo, title, what she does, bio,
     Instagram, instant vs ask-first, and which services she offers at her
     own price and time. The owner can edit anyone's. OFF on the switch =
     gone from the booking site until it is turned back on. */
  function profPick(){
    var a=S.avail||{};
    if(me&&me.role==='admin'){ return (a.team||[]).filter(function(p){return p.id===S.profSel;})[0]||null; }
    return a.mine||null;
  }
  function money(c){ return (Number(c||0)/100).toFixed(2).replace(/\.00$/,''); }
  /* ---- the salon's opening hours (owner) ----
     The booking site only offers times inside BOTH these hours and each
     person's own working hours, so a salon with none set can't be booked. */
  /* ---- Booking settings (owner): notice, emails, alerts ---- */
  function bookingRulesCard(){
    var r=S.rules;
    if(r===undefined){ loadRules(); return '<div class="card"><h2>Booking settings</h2>'+empty('⚙','Loading…')+'</div>'; }
    r=r||{noticeHours:0,confirmNote:'',ownerAlerts:true};
    var pol=S.pay||{}, win=pol.cancelWindowHours;
    var opts=[[0,'Any open time (no minimum)'],[1,'1 hour'],[2,'2 hours'],[3,'3 hours'],[4,'4 hours'],[12,'12 hours'],[24,'1 day'],[48,'2 days']];
    if(opts.every(function(o){return o[0]!==Number(r.noticeHours);})) opts.push([Number(r.noticeHours),r.noticeHours+' hours']);
    return '<div class="card"><h2>Booking settings</h2><p class="sub">How online booking works for your clients.</p>'
      + '<div class="fld"><label for="br-notice">Minimum notice for online bookings</label><select id="br-notice">'+opts.map(function(o){return '<option value="'+o[0]+'"'+(Number(r.noticeHours)===o[0]?' selected':'')+'>'+esc(o[1])+'</option>';}).join('')+'</select>'
      + '<p class="hint" style="margin:4px 0 0">Clients can\'t book online closer than this. Same-day clients see your phone number to call or text.</p></div>'
      + '<div class="fld"><label>Cancellation policy</label><p class="hint" style="margin:2px 0 0">'+(win!=null?'Free cancellation up to <b>'+esc(win)+' hours</b> before. ':'')+'Deposits, the no-show fee and the free-cancellation window are set under <a href="#" onclick="go(\'payments\');return false">Payments</a>. Clients can change or cancel online from the link in their emails until that deadline.</p></div>'
      + '<div class="fld"><label>Reminders</label><p class="hint" style="margin:2px 0 0">Every confirmed client gets a reminder email the day before, with links to change the time or cancel.</p></div>'
      + '<div class="fld"><label for="br-note">Note added to confirmation &amp; reminder emails</label><textarea id="br-note" rows="3" maxlength="500" placeholder="e.g. Free parking behind the building. Please arrive with clean, dry hair.">'+esc(r.confirmNote||'')+'</textarea></div>'
      + '<label class="chkrow" style="margin-top:10px"><input type="checkbox" id="br-alerts"'+(r.ownerAlerts!==false?' checked':'')+'> Email me about every new online booking (each stylist always gets their own)</label>'
      + '<div class="vacts" style="margin-top:10px"><button class="btn" onclick="saveRules(this)">Save booking settings</button></div><p class="msg" id="brMsg"></p></div>';
  }
  function loadRules(){
    if(S.rulesLoading) return; S.rulesLoading=true;
    api('booking-rules?slug='+encodeURIComponent(slug)+'&full=1').then(function(r){
      S.rulesLoading=false; S.rules=(r.status===200&&r.data.ok)?r.data.rules:null;
      if(S.route==='availability') render();
    });
  }
  window.saveRules=function(btn){
    hideMsg('brMsg'); btn.disabled=true;
    api('booking-rules','POST',{slug:slug,noticeHours:Number($('br-notice').value)||0,confirmNote:$('br-note').value,ownerAlerts:$('br-alerts').checked}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('brMsg',(r.data&&r.data.error)||'Could not save.');
      S.rules=r.data.rules; msg('brMsg','Saved ✓ — live on your booking page now',true); toast('Booking settings saved','ok');
    });
  };
  function salonHoursCard(a){
    var sh={}; (a.salonHours||[]).forEach(function(x){ sh[Number(x.weekday)]=x; });
    var anyOpen=Object.keys(sh).some(function(k){ return !sh[k].closed; });
    var h='<div class="card"><h2>Opening hours</h2>'
      + '<p class="sub">When the salon is open. Clients can only book inside these hours, and new team members start with these as their working hours.</p>'
      + (anyOpen?'':'<p class="msg show" style="color:var(--warn,#b3541e);margin:0 0 8px">No opening hours yet — until you set them, your booking page shows "no openings" every day.</p>')
      + '<div class="hrs">';
    for(var wd=0; wd<7; wd++){
      var d=sh[wd], open=!!(d&&!d.closed);
      var from=(open&&d.opens)||'09:00', to=(open&&d.closes)||'18:00';
      h+='<div class="hrow'+(open?' on':'')+'" style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--line,#eee);flex-wrap:wrap">'
        + '<label style="flex:0 0 120px;display:flex;align-items:center;gap:8px;cursor:pointer;margin:0"><input type="checkbox" class="sh-open" data-wd="'+wd+'"'+(open?' checked':'')+' onchange="phToggle(this)"> <span>'+HDAYS[wd]+'</span></label>'
        + '<span style="display:flex;align-items:center;gap:6px"><input type="time" step="900" class="sh-from" data-wd="'+wd+'" value="'+from+'"'+(open?'':' disabled')+' style="padding:5px">'
        + ' <span class="hint" style="margin:0">to</span> '
        + '<input type="time" step="900" class="sh-to" data-wd="'+wd+'" value="'+to+'"'+(open?'':' disabled')+' style="padding:5px"></span></div>';
    }
    h+='</div><div class="vacts" style="margin-top:8px"><button class="btn" onclick="salonHoursSave(this)">Save salon opening hours</button></div><p class="msg" id="shMsg"></p></div>';
    return h;
  }
  window.salonHoursSave=function(btn){
    hideMsg('shMsg'); btn.disabled=true;
    var hours=[];
    Array.prototype.forEach.call(document.querySelectorAll('.sh-open'),function(cb){
      var wd=parseInt(cb.getAttribute('data-wd'),10);
      var f=document.querySelector('.sh-from[data-wd="'+wd+'"]'), t=document.querySelector('.sh-to[data-wd="'+wd+'"]');
      hours.push({weekday:wd, closed:!cb.checked, opens:f?f.value:'', closes:t?t.value:''});
    });
    if(hours.some(function(d){ return !d.closed && (!d.opens||!d.closes||d.opens>=d.closes); })){ btn.disabled=false; return msg('shMsg','Each open day needs an opening time earlier than its closing time.'); }
    if(!hours.some(function(d){ return !d.closed; })){ btn.disabled=false; return msg('shMsg','Pick at least one open day.'); }
    api('availability','POST',{slug:slug,action:'salon-hours',hours:hours}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('shMsg',(r.data&&r.data.error)||'Could not save the hours.');
      S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||[]};
      toast('Opening hours saved — they\'re live on your site','ok'); S.savedFlash='sh'; if(window.loadCalExtra) loadCalExtra(); render();
    });
  };

  /* ---- working hours, per person ----
     The days & times this person takes bookings. This is what the public site
     turns into openings: a person with the switch on but no hours here shows
     "no openings" every day, which is exactly the trap we're closing. */
  var HDAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  function hoursEditor(p, a, inline){
    var whom = inline ? 'they take' : 'you take';
    var salon={}; (a.salonHours||[]).forEach(function(h){ salon[Number(h.weekday)]=h; });
    var mine={}; (p.hours||[]).forEach(function(h){ mine[Number(h.weekday)]={opens:h.opens,closes:h.closes}; });
    var who1=inline?(String(p.name||'').split(' ')[0]+'\'s'):'My';
    var h='<label style="margin-top:16px">'+(inline?esc(who1)+' working hours':'My working hours')+'</label>'
      + '<p class="hint" style="margin:0 0 8px">The days and times '+whom+' bookings. Clients only see openings inside these hours — a day left off shows nothing on the booking site.</p>'
      + '<div class="hrs">';
    for(var wd=0; wd<7; wd++){
      var m=mine[wd], sh=salon[wd], open=!!m;
      var from=(m&&m.opens)||(sh&&!sh.closed&&sh.opens)||'09:00';
      var to=(m&&m.closes)||(sh&&!sh.closed&&sh.closes)||'17:00';
      h+='<div class="hrow'+(open?' on':'')+'" style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--line,#eee);flex-wrap:wrap">'
        + '<label style="flex:0 0 120px;display:flex;align-items:center;gap:8px;cursor:pointer;margin:0"><input type="checkbox" class="ph-open" data-wd="'+wd+'"'+(open?' checked':'')+' onchange="phToggle(this)"> <span>'+HDAYS[wd]+'</span></label>'
        + '<span style="display:flex;align-items:center;gap:6px"><input type="time" step="900" class="ph-from" data-wd="'+wd+'" value="'+from+'"'+(open?'':' disabled')+' style="padding:5px">'
        + ' <span class="hint" style="margin:0">to</span> '
        + '<input type="time" step="900" class="ph-to" data-wd="'+wd+'" value="'+to+'"'+(open?'':' disabled')+' style="padding:5px"></span></div>';
    }
    h+='</div>'
      + '<div class="vacts" style="margin-top:8px"><button class="btn" onclick="profSaveHours(\''+esc(p.id)+'\',this)">Save '+(inline?esc(who1)+' hours':'my hours')+'</button>'
      + '<button class="btn ghost" onclick="profDefaultHours(\''+esc(p.id)+'\',this)">Use salon hours</button></div>'
      + '<p class="msg" id="phMsg"></p>';
    return h;
  }
  window.phToggle=function(cb){ var row=cb.closest('.hrow'); if(!row) return; row.classList.toggle('on',cb.checked); Array.prototype.forEach.call(row.querySelectorAll('input[type=time]'),function(i){ i.disabled=!cb.checked; }); };
  window.profSaveHours=function(id,btn){
    hideMsg('phMsg'); btn.disabled=true;
    var hours=[];
    Array.prototype.forEach.call(document.querySelectorAll('.ph-open'),function(cb){
      var wd=parseInt(cb.getAttribute('data-wd'),10);
      var f=document.querySelector('.ph-from[data-wd="'+wd+'"]'), t=document.querySelector('.ph-to[data-wd="'+wd+'"]');
      hours.push({weekday:wd, closed:!cb.checked, opens:f?f.value:'', closes:t?t.value:''});
    });
    if(hours.some(function(d){ return !d.closed && (!d.opens||!d.closes||d.opens>=d.closes); })){ btn.disabled=false; return msg('phMsg','Each open day needs a start time earlier than its end time.'); }
    if(!hours.some(function(d){ return !d.closed; })){ btn.disabled=false; return msg('phMsg','Pick at least one working day, or turn bookings off instead.'); }
    api('availability','POST',{slug:slug,action:'hours',stylistId:id,hours:hours}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('phMsg',(r.data&&r.data.error)||'Could not save hours.');
      S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||(S.avail&&S.avail.salonHours)||[]};
      toast('Hours saved','ok'); S.savedFlash='ph'; if(window.loadCalExtra) loadCalExtra(); render();
    });
  };
  window.profDefaultHours=function(id,btn){
    hideMsg('phMsg'); btn.disabled=true;
    api('availability','POST',{slug:slug,action:'hours-default',stylistId:id}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('phMsg',(r.data&&r.data.error)||'Could not apply salon hours.');
      S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||(S.avail&&S.avail.salonHours)||[]};
      toast('Using salon hours','ok'); if(window.loadCalExtra) loadCalExtra(); render();
    });
  };
  /* the editable card for one person */
  function profEditor(p, a, inline){
    var isAdmin=me&&me.role==='admin', svcs=a.services||[], cat='';
    var offer={}; (p.offers||[]).forEach(function(o){ offer[o.serviceId]=o; });
    var h='<div class="'+(inline?'profinline':'card')+'"><div class="rowbtw"><div><h2>'+(inline?esc(p.name):'My profile')+'</h2>'
      + '<p class="sub">This is the card clients see on the booking site.</p></div>'
      + '<div>'+(p.accepting?'<span class="chip live">Taking bookings</span> ':'<span class="chip critc">Not taking bookings</span> ')
      + '<button class="btn '+(p.accepting?'ghost':'')+' sm" onclick="setAvail(\''+esc(p.id)+'\','+(p.accepting?'false':'true')+',this)">'+(p.accepting?'Turn off':'Turn on')+'</button>'
      + (inline?' <button class="btn ghost sm" onclick="profSelect(null)">Close</button>':'')+'</div></div>'
      + '<div class="profhead"><div class="profav">'+(p.photoUrl?'<img src="'+esc(p.photoUrl)+'" alt="">':'<span>'+esc(initials(p.name))+'</span>')+'</div>'
      + '<div><label class="btn ghost sm upl">'+(p.photoUrl?'Change photo':'Add a photo')+'<input type="file" accept="image/*" hidden onchange="profPhoto(\''+esc(p.id)+'\',this)"></label>'
      + '<p class="hint" style="margin:6px 0 0">A clear head-and-shoulders shot works best. It\'s cropped to a square.</p></div></div>'
      + (isAdmin?'<div class="fld"><label for="pf-name">Name</label><input id="pf-name" value="'+esc(p.name)+'"></div>':'')
      + '<div class="frow"><div class="fld"><label for="pf-role">Title</label><input id="pf-role" placeholder="Hairstylist, Nail Tech, Esthetician…" value="'+esc(p.role)+'"></div>'
      + '<div class="fld"><label for="pf-spec">'+(inline?'Known for':'What you\'re known for')+'</label><input id="pf-spec" placeholder="Color & long haircuts" value="'+esc(p.specialty)+'"></div></div>'
      + '<div class="fld"><label for="pf-bio">'+(inline?'About':'About you')+'</label><textarea id="pf-bio" rows="4" placeholder="A couple of friendly sentences — who you are, what you love doing, what clients can expect.">'+esc(p.bio)+'</textarea></div>'
      + '<div class="frow"><div class="fld"><label for="pf-ig">Instagram</label><input id="pf-ig" placeholder="yourhandle" value="'+esc(p.instagram)+'"></div>'
      + '<div class="fld"><label for="pf-mode">How clients book</label><select id="pf-mode"><option value="instant"'+(p.bookingMode!=='request'?' selected':'')+'>Book instantly</option><option value="request"'+(p.bookingMode==='request'?' selected':'')+'>Ask first (stylist confirms)</option></select></div></div>'
      + hoursEditor(p, a, inline)
      + '<label style="margin-top:16px">Services offered</label><p class="hint" style="margin:0 0 6px">'+(inline?'Tick what they do. Change the price or minutes if theirs differ from the salon\'s menu.':'Tick what you do. Change the price or minutes if yours differ from the salon\'s menu.')+'</p>';
    var anyDiff=false;
    if(!svcs.length) h+='<p class="hint">No services on the menu yet — the owner adds them under Services.</p>';
    else{
      h+='<div class="svclist" style="max-height:none">';
      svcs.forEach(function(sv){
        if(sv.category!==cat){ cat=sv.category; if(cat) h+='<div class="svccat">'+esc(cat)+'</div>'; }
        var o=offer[sv.id];
        var diff=o&&((Number(o.minutes||0)!==Number(sv.minutes||0))||(Number(o.priceCents||0)!==Number(sv.priceCents||0)));
        if(diff) anyDiff=true;
        h+='<div class="svcrow"><label class="svcopt" style="flex:1"><input type="checkbox" class="pf-svc" value="'+esc(sv.id)+'"'+(o?' checked':'')+' onchange="this.closest(\'.svcrow\').classList.toggle(\'on\',this.checked)"> <span>'+esc(sv.name)+'</span>'
          + (diff?' <span class="hint" style="margin:0;font-size:.78rem;color:var(--warn,#b3541e)" title="Different from the salon menu">menu: '+(sv.priceCents?'$'+money(sv.priceCents)+' · ':'')+esc(sv.minutes)+' min</span>':'')+'</label>'
          + '<span class="svcnum">$<input type="number" min="0" step="1" class="pf-price" data-id="'+esc(sv.id)+'" data-menu="'+money(sv.priceCents)+'" value="'+money(o?o.priceCents:sv.priceCents)+'"></span>'
          + '<span class="svcnum"><input type="number" min="5" step="5" class="pf-min" data-id="'+esc(sv.id)+'" data-menu="'+esc(sv.minutes)+'" value="'+(o?o.minutes:sv.minutes)+'"> min</span></div>';
      });
      h+='</div>';
      if(anyDiff) h+='<p class="hint" style="margin:6px 0 0">Some prices or lengths differ from the salon menu (shown in orange). <a href="#" onclick="profMatchMenu();return false">Use the menu’s prices and lengths</a>, then save.</p>';
    }
    var cats=[]; svcs.forEach(function(sv){ if(sv.category&&cats.indexOf(sv.category)<0) cats.push(sv.category); });
    h+='<div class="svcadd"><b>Offer something that isn\'t on the list?</b><p class="hint" style="margin:2px 0 8px">Add it here — it goes on the salon\'s menu under the category you pick, bookable with '+(inline?'them':'you')+'.</p>'
      + '<div class="frow"><div class="fld" style="margin-top:0;flex:2"><label for="ns-svc">Service</label><input id="ns-svc" placeholder="e.g. Lash lift"></div>'
      + '<div class="fld" style="margin-top:0"><label for="ns-cat">Category</label><input id="ns-cat" list="ns-cats" placeholder="Nails, Color…"><datalist id="ns-cats">'+cats.map(function(c){return '<option value="'+esc(c)+'">';}).join('')+'</datalist></div>'
      + '<div class="fld" style="margin-top:0;flex:0 0 90px"><label for="ns-price">Price $</label><input id="ns-price" type="number" min="0" step="1"></div>'
      + '<div class="fld" style="margin-top:0;flex:0 0 90px"><label for="ns-min">Minutes</label><input id="ns-min" type="number" min="5" step="5" value="60"></div></div>'
      + '<button class="btn ghost sm" style="margin-top:8px" onclick="profAddService(\''+esc(p.id)+'\',this)">Add service</button></div>';
    h+='<div class="vacts"><button class="btn" onclick="profSave(\''+esc(p.id)+'\',this)">Save '+(inline?esc(String(p.name||'').split(' ')[0])+'\'s card':'my card')+'</button>'+(inline?'<button class="btn ghost" onclick="profSelect(null)">Close</button>':'')+'</div><p class="msg" id="pfMsg"></p></div>';
    return h;
  }
  VIEWS.availability=function(){
    var a=S.avail;
    if(a===undefined){ return '<div class="card"><h2>My profile</h2>'+empty('◐','Loading…')+'</div>'; }
    if(a===null){ return '<div class="card"><h2>My profile</h2>'+empty('◐','Could not load this right now — try again in a moment.')+'</div>'; }
    var isAdmin=me&&me.role==='admin', h='';
    if(isAdmin){
      h+=salonHoursCard(a);
      h+=bookingRulesCard();
      h+='<div class="card"><h2>Team</h2><p class="sub">Tap a person to open their card and make changes, or switch their bookings on and off. Off means they disappear from the booking site until it\'s turned back on; what\'s already on their calendar stays.</p>';
      var team=a.team||[];
      if(!team.length) h+='<p class="hint">No team members yet — add one under Staff.</p>';
      else{
        h+='<div class="lst">';
        team.forEach(function(p){
          var open=p.id===S.profSel;
          h+=availCard(p, true, open);
          if(open) h+=profEditor(p, a, true);
        });
        h+='</div>';
      }
      return h+'</div>';
    }
    var p=a.mine;
    if(!p) return '<div class="card"><h2>My profile</h2><p class="hint">You\'re not on the booking site\'s team list yet. Add yourself — you start hidden, and nothing shows to clients until you turn bookings on.</p><button class="btn" onclick="joinTeam(this)">Add me to the team</button></div>';
    return profEditor(p, a, false);
  };
  function availCard(p, canEdit, selected){
    return '<div class="li static'+(selected?' sel':'')+'"><div class="av">'+(p.photoUrl?'<img src="'+esc(p.photoUrl)+'" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%">':esc(initials(p.name)))+'</div>'
      + '<div class="bd" style="cursor:pointer" onclick="profSelect(\''+esc(p.id)+'\')"><div class="t1">'+esc(p.name)+' '+(p.invited?'<span class="chip warnc" title="Invite sent — they haven\'t set a password yet. You can set their hours and services now.">Invited</span> ':'')+(p.accepting?'<span class="chip live">Taking bookings</span>':'<span class="chip critc">Not taking bookings</span>')+'</div>'
      + '<div class="t2">'+esc(p.role||'')+(p.specialty?' · '+esc(p.specialty):'')+(!p.photoUrl||!p.bio?' · <span style="color:var(--warn)">card not finished</span>':'')+'</div></div>'
      + (canEdit?'<div class="vacts"><button class="btn ghost sm" onclick="profSelect(\''+esc(p.id)+'\')">'+(selected?'Close':'Edit')+'</button><button class="btn '+(p.accepting?'ghost':'')+' sm" onclick="setAvail(\''+esc(p.id)+'\','+(p.accepting?'false':'true')+',this)">'+(p.accepting?'Turn off':'Turn on')+'</button></div>':'')
      + '</div>';
  }
  window.profSelect=function(id){ S.profSel=(id&&S.profSel===id)?null:id; render(); var el=document.querySelector('.li.sel'); if(el&&id) el.scrollIntoView({behavior:'smooth',block:'start'}); };
  window.profSave=function(id,btn){
    hideMsg('pfMsg'); btn.disabled=true;
    var offers=profOffers();
    var nm=$('pf-name');
    api('availability','POST',{slug:slug,action:'profile',stylistId:id,name:nm?nm.value.trim():undefined,role:$('pf-role').value.trim(),specialty:$('pf-spec').value.trim(),bio:$('pf-bio').value.trim(),instagram:$('pf-ig').value.trim(),bookingMode:$('pf-mode').value,offers:offers}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('pfMsg',(r.data&&r.data.error)||'Could not save.');
      S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||(S.avail&&S.avail.salonHours)||[]};
      toast('Saved','ok'); S.savedFlash='pf'; loadCalExtra(); render();
    });
  };
  window.profMatchMenu=function(){
    document.querySelectorAll('.pf-price[data-menu],.pf-min[data-menu]').forEach(function(x){ x.value=x.getAttribute('data-menu'); });
    toast('Menu prices and lengths filled in — tap Save to keep them','ok');
  };
  function profOffers(){
    var offers=[]; document.querySelectorAll('.pf-svc:checked').forEach(function(x){
      var pr=document.querySelector('.pf-price[data-id="'+x.value+'"]'), mn=document.querySelector('.pf-min[data-id="'+x.value+'"]');
      offers.push({serviceId:x.value, priceCents:Math.round(parseFloat(pr&&pr.value||'0')*100), minutes:parseInt(mn&&mn.value||'0',10)});
    });
    return offers;
  }
  window.profAddService=function(id,btn){
    hideMsg('pfMsg');
    var name=$('ns-svc').value.trim(); if(!name) return msg('pfMsg','Give the service a name first.');
    btn.disabled=true;
    api('availability','POST',{slug:slug,action:'service-add',stylistId:id,name:name,category:$('ns-cat').value.trim(),priceCents:Math.round(parseFloat($('ns-price').value||'0')*100),minutes:parseInt($('ns-min').value||'60',10),offers:profOffers()}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('pfMsg',(r.data&&r.data.error)||'Could not add that service.');
      S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||(S.avail&&S.avail.salonHours)||[]};
      toast('Added and ticked for you','ok'); render();
      var el=document.querySelector('.svcadd'); if(el) el.scrollIntoView({behavior:'smooth',block:'center'});
    });
  };
  window.profPhoto=function(id,input){
    var f=input.files&&input.files[0]; if(!f) return;
    toast('Uploading photo…');
    svResize(f, 900, false, function(dataUrl){
      if(!dataUrl) return toast('Could not read that image','err');
      api('availability','POST',{slug:slug,action:'photo',stylistId:id,data:dataUrl}).then(function(r){
        if(!(r.status===200&&r.data.ok)) return toast((r.data&&r.data.error)||'Upload failed','err');
        S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||(S.avail&&S.avail.salonHours)||[]};
        toast('Photo saved','ok'); render();
      });
    });
  };
  window.setAvail=function(id,on,btn){
    if(btn) btn.disabled=true;
    api('availability','POST',{slug:slug,stylistId:id,accepting:on}).then(function(r){
      if(!(r.status===200&&r.data.ok)){ if(btn) btn.disabled=false; return toast((r.data&&r.data.error)||'Could not change that','err'); }
      S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||(S.avail&&S.avail.salonHours)||[]};
      toast(on?'Back on — clients can book again':'Off — hidden from the booking site','ok');
      loadCalExtra(); render();
    });
  };
  window.joinTeam=function(btn){
    if(btn) btn.disabled=true;
    api('availability','POST',{slug:slug,action:'join'}).then(function(r){
      if(!(r.status===200&&r.data.ok)){ if(btn) btn.disabled=false; return toast((r.data&&r.data.error)||'Could not add you','err'); }
      S.avail={mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||(S.avail&&S.avail.salonHours)||[]}; toast('You\'re on the team — finish your card, then turn bookings on','ok'); loadCalExtra(); render();
    });
  };
  function loadAvailability(){
    return api('availability?slug='+encodeURIComponent(slug)).then(function(r){
      S.avail = (r.status===200&&r.data.ok) ? {mine:r.data.mine,team:r.data.team||[],services:r.data.services||[],salonHours:r.data.salonHours||[]} : null;
      if(S.route==='availability'||S.route==='today') render();
    });
  }

  /* ---------------- clients (real list from the client table) ---------------- */
  function clientRow(c){
    var hay=((c.name||'')+' '+(c.email||'')+' '+(c.phone||'')).toLowerCase();
    return '<div class="li static" data-hay="'+esc(hay)+'"><input type="checkbox" class="bchk-clients" data-id="'+esc(c.id)+'" onclick="bulkSync(\'clients\')" style="margin-right:10px;flex:none"><div class="av">'+esc(initials(c.name||c.email||'?'))+'</div>'
      + '<div class="bd" style="cursor:pointer" onclick="openClient(\''+esc(c.id)+'\')"><div class="t1">'+esc(c.name||'Client')+'</div>'
      + '<div class="t2">'+esc(c.email||'')+(c.phone?(c.email?' · ':'')+esc(c.phone):'')+' · <span style="color:var(--accent)">view history</span></div></div></div>';
  }
  function cliMoney(cents){ return '$'+(Number(cents||0)/100).toFixed(2); }
  function cliWhen(iso){ if(!iso) return '—'; var d=new Date(iso); return d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}); }
  function cliWhenT(iso){ if(!iso) return '—'; var d=new Date(iso); return d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'})+' · '+d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}); }
  window.openClient=function(id){
    openModal('<h3>Client</h3><p class="msub">Loading history…</p>');
    api('clients?slug='+encodeURIComponent(slug)+'&client='+encodeURIComponent(id)).then(function(r){
      if(!(r.status===200&&r.data.ok)){
        return openModal('<h3>Client</h3><p class="msub">'+esc((r.data&&r.data.error)||'Could not load this client.')+'</p><div class="mact"><button class="btn ghost" onclick="closeModal()">Close</button></div>');
      }
      var cli=r.data.client, st=cli.stats||{};
      var visits=cli.visits||[], nowMs=Date.now();
      var upcoming=visits.filter(function(v){ return v.startsAt && new Date(v.startsAt).getTime()>=nowMs && ['cancelled','declined','expired','no_show','completed'].indexOf(v.status)<0; })
                          .sort(function(a,b){ return new Date(a.startsAt)-new Date(b.startsAt); });
      var past=visits.filter(function(v){ return upcoming.indexOf(v)<0; })
                     .sort(function(a,b){ return new Date(b.startsAt)-new Date(a.startsAt); });
      var lastDone=past.filter(function(v){ return v.status==='completed'||v.status==='confirmed'||!v.status; })[0];
      var h='<h3>'+esc(cli.name||'Client')+'</h3>'
        + '<p class="msub">'+esc(cli.email||'')+(cli.phone?(cli.email?' · ':'')+esc(cli.phone):'')+'</p>'
        + '<div class="tiles" style="margin:12px 0">'
        + tile('Visits', String(st.completed||0), (st.total&&st.total!==st.completed)?(st.total+' incl. upcoming'):'Completed')
        + tile('Total spent', cliMoney(st.totalSpentCents), 'Completed visits')
        + tile('No-shows', String(st.noShows||0), st.noShows?'Heads up':'None')
        + tile('Last visit', cliWhen(lastDone?lastDone.startsAt:null), lastDone?(lastDone.service||''):'')
        + tile('Next visit', cliWhen(upcoming[0]?upcoming[0].startsAt:null), upcoming[0]?(upcoming[0].service||''):'Nothing booked')
        + '</div>'
        + '<div class="fld"><label for="cli-notes">Private notes</label><textarea id="cli-notes" rows="3" placeholder="Preferences, allergies, colour formula, anything to remember…">'+esc(cli.notes||'')+'</textarea></div>'
        + '<div class="vacts"><button class="btn" onclick="saveClientNote(this,\''+esc(cli.id)+'\')">Save notes</button></div><p class="msg" id="cnMsg"></p>'
        + '<h4 style="margin:14px 0 6px">Visit history</h4>';
      var row=function(v){
          var sc = v.status==='completed'?'<span class="chip neut">Done</span>'
                 : v.status==='no_show'?'<span class="chip critc">No-show</span>'
                 : v.status==='confirmed'?'<span class="chip live">Confirmed</span>'
                 : (v.status==='cancelled'||v.status==='declined')?'<span class="chip mock">Canceled</span>'
                 : '<span class="chip warnc">'+esc(v.status||'')+'</span>';
          return '<button class="li" onclick="closeModal();calJumpTo(\''+esc(v.id)+'\',\''+esc(v.startsAt)+'\')" title="See it on the calendar"><div class="bd"><div class="t1">'+cliWhenT(v.startsAt)+' '+sc+'</div>'
            + '<div class="t2">'+esc(v.service||'Appointment')+(v.stylist?' · '+esc(v.stylist):'')+(v.priceCents?' · '+cliMoney(v.priceCents):'')+'</div></div><span class="chip mock">calendar ›</span></button>';
      };
      h=h.replace('<h4 style="margin:14px 0 6px">Visit history</h4>','');
      h+='<h4 style="margin:14px 0 6px">Upcoming'+(upcoming.length?' ('+upcoming.length+')':'')+'</h4>';
      h+= upcoming.length ? '<div class="lst">'+upcoming.map(row).join('')+'</div>' : '<p class="msub">Nothing booked ahead. <a href="#" onclick="closeModal();openCalAdd({client:'+JSON.stringify({name:cli.name||'',email:cli.email||'',phone:cli.phone||''}).replace(/"/g,'&quot;')+'});return false">Book them in</a></p>';
      h+='<h4 style="margin:14px 0 6px">Past visits'+(past.length?' ('+past.length+')':'')+'</h4>';
      h+= past.length ? '<div class="lst">'+past.map(row).join('')+'</div>' : '<p class="msub">No visits yet.</p>';
      h+='<div class="mact"><button class="btn ghost" onclick="closeModal()">Close</button></div>';
      openModal(h);
    });
  };
  window.saveClientNote=function(btn,id){
    hideMsg('cnMsg'); btn.disabled=true;
    api('clients','POST',{slug:slug,action:'note',id:id,notes:$('cli-notes').value}).then(function(r){
      btn.disabled=false;
      if(r.status===200&&r.data.ok) msg('cnMsg','Saved',true); else msg('cnMsg',(r.data&&r.data.error)||'Could not save.');
    });
  };
  VIEWS.clients=function(){
    var h='<div class="card"><div class="rowbtw"><div><h2>Clients</h2>'
      + '<p class="sub">Everyone who has booked with you or that you imported. Search by name, email or phone.</p></div>'
      + '<button class="btn ghost sm" onclick="go(\'import\')">Import clients</button></div>';
    if(S.clients===undefined){ return h+empty('☺','Loading your clients…')+'</div>'; }
    if(!S.clients.length){ return h+empty('☺','No clients yet — import your list, or they build up as people book.')+'</div>'; }
    h+='<div class="fld"><input id="cliSearch" type="search" placeholder="Search '+S.clients.length+' clients…" oninput="filterClients(this.value)"></div>'
      + bulkBar('clients')
      + '<div class="lst" id="cliList">'+S.clients.map(clientRow).join('')+'</div>';
    return h+'</div>';
  };
  window.filterClients=function(q){
    q=String(q||'').toLowerCase().trim();
    var list=document.getElementById('cliList'); if(!list) return;
    Array.prototype.forEach.call(list.children,function(el){
      var hay=el.getAttribute('data-hay')||'';
      el.style.display=(!q||hay.indexOf(q)!==-1)?'':'none';
    });
  };

  /* ---------------- insights (real numbers from loaded data) ---------------- */
  VIEWS.insights=function(){
    var bs=S.bookings||[], now=Date.now(), MO=30*24*3600*1000;
    var upcoming=bs.filter(function(b){var st=String(b.status||'').toLowerCase(); return b.startsAt && new Date(b.startsAt).getTime()>=now && ['canceled','cancelled','done','declined','no_show'].indexOf(st)<0;});
    var needReply=bs.filter(function(b){return String(b.status||'new').toLowerCase()==='new';});
    var done=bs.filter(function(b){return String(b.status||'').toLowerCase()==='done';});
    var sales=S.sales||[];
    var salesTotal=sales.reduce(function(s,x){return s+(x.refunded?0:(x.amountCents||0));},0);
    var salesMo=sales.filter(function(x){return !x.refunded && x.created && (now-new Date(x.created).getTime())<MO;})
                     .reduce(function(s,x){return s+(x.amountCents||0);},0);
    var clientCount=S.clients===undefined?'—':String(S.clients.length);
    var h='<div class="card"><h2>Insights</h2><p class="sub">The numbers behind your salon — from your real bookings and sales.</p></div>'
      + '<div class="tiles">'
      + tile('Upcoming appts',String(upcoming.length),upcoming.length?'Booked ahead':'Nothing booked yet')
      + tile('Needs a reply',String(needReply.length),needReply.length?'Waiting on you':'All caught up')
      + tile('Clients',clientCount,S.clients===undefined?'Loading…':'On your books')
      + tile('Completed',String(done.length),'Marked done')
      + tile('Sales · 30 days',centsFmt(salesMo),'Money in, last 30 days')
      + tile('Sales · all time',centsFmt(salesTotal),sales.length?'Every paid sale':'No sales yet')
      + '</div>';
    return h;
  };

  /* ---------------- inventory (real products in the product table) ---------------- */
  VIEWS.inventory=function(){
    var h='<div class="card"><h2>Add a product</h2><p class="sub">Retail you sell at the counter — shampoo, tools, gift cards. Track the price and how many you have.</p>'
      + '<div class="fld"><label for="np-name">Product name</label><input id="np-name" type="text" placeholder="e.g. Daily Shampoo 8oz"></div>'
      + '<div class="fld"><label for="np-sku">SKU (optional)</label><input id="np-sku" type="text" placeholder="e.g. SHMP-08"></div>'
      + '<div class="fld"><label for="np-price">Price ($)</label><input id="np-price" type="number" inputmode="decimal" min="0" step="0.01" placeholder="24"></div>'
      + '<div class="fld"><label for="np-stock">In stock</label><input id="np-stock" type="number" inputmode="numeric" min="0" step="1" placeholder="0"></div>'
      + '<button class="btn" onclick="saveProduct(this)">Add product</button><p class="msg" id="prodMsg"></p></div>';
    h+='<div class="card"><div class="rowbtw"><div><h2>Products</h2><p class="sub">Your retail list.</p></div>'
      + '<button class="btn ghost sm" onclick="go(\'import\')">Import products</button></div>';
    if(S.products===undefined){ h+=empty('◫','Loading…'); }
    else if(!S.products.length){ h+=empty('◫','No products yet — add one above or import your list.'); }
    else{
      var lowN=S.products.filter(function(p){return p.stock===0||(p.lowAt!=null&&p.stock<=p.lowAt);}).length;
      if(lowN) h+='<p class="hint" style="color:var(--accent)"><b>'+lowN+'</b> product'+(lowN===1?'':'s')+' low or out of stock.</p>';
      h+=bulkBar('inventory');
      h+='<div class="lst">'+S.products.map(function(p){
        var low = p.stock===0 ? ' <span class="chip critc">Out</span>'
                : (p.lowAt!=null && p.stock<=p.lowAt ? ' <span class="chip warnc">Low</span>' : '');
        var thumb = p.image
          ? '<img src="'+esc(p.image)+'" alt="" style="width:42px;height:42px;object-fit:cover;border-radius:8px;flex:none;margin-right:10px">'
          : '<div style="width:42px;height:42px;border-radius:8px;flex:none;margin-right:10px;display:grid;place-items:center;background:rgba(127,127,127,.12)">◫</div>';
        return '<div class="li static"><input type="checkbox" class="bchk-inventory" data-id="'+esc(p.id)+'" onclick="bulkSync(\'inventory\')" style="margin-right:10px;flex:none">'
          + thumb
          + '<div class="bd"><div class="t1">'+esc(p.name)+(p.sku?' <span class="chip neut">'+esc(p.sku)+'</span>':'')+low+'</div>'
          + '<div class="t2">'+centsFmt(p.price||0)+' · '+(p.stock||0)+' in stock</div></div>'
          + '<div class="vacts"><button class="btn ghost sm" onclick="editProduct(\''+esc(p.id)+'\')">Edit</button>'
          + '<button class="btn ghost sm" onclick="delProduct(\''+esc(p.id)+'\')">Remove</button></div></div>';
      }).join('')+'</div>';
    }
    return h+'</div>';
  };
  window.saveProduct=function(btn){
    hideMsg('prodMsg'); btn.disabled=true;
    api('products','POST',{slug:slug,name:$('np-name').value.trim(),sku:$('np-sku').value.trim(),
      price:$('np-price').value,stock:$('np-stock').value}).then(function(r){
      btn.disabled=false;
      if(r.status===200&&r.data.ok){
        /* show it straight away and clear the form so it can't be added twice */
        if(r.data.product){ S.products=(S.products||[]).filter(function(p){return p.id!==r.data.product.id;}).concat([r.data.product]); }
        ['np-name','np-sku','np-price','np-stock'].forEach(function(id){ if($(id)) $(id).value=''; });
        toast('Product added','ok'); render(); loadProducts();
      }
      else msg('prodMsg', r.data.error||'Could not add that.');
    });
  };
  window.delProduct=function(id){
    if(!confirm('Remove this product? This cannot be undone.')) return;
    api('products','POST',{slug:slug,action:'delete',id:id}).then(function(r){
      if(!r.data.ok) return toast(r.data.error||'Could not remove','err');
      S.products=undefined; toast('Removed','ok'); loadProducts();
    });
  };
  window.editStock=function(id,cur){
    var v=prompt('How many in stock?',String(cur)); if(v===null) return;
    var n=parseInt(v,10); if(!isFinite(n)||n<0) return toast('Enter a number','err');
    api('products','POST',{slug:slug,action:'stock',id:id,stock:n}).then(function(r){
      if(!r.data.ok) return toast(r.data.error||'Could not update','err');
      S.products=undefined; toast('Stock updated','ok'); loadProducts();
    });
  };
  window.editProduct=function(id){
    var p=(S.products||[]).filter(function(x){return x.id===id;})[0]; if(!p) return;
    openModal('<h3>Edit product</h3>'
      + '<div style="display:flex;gap:12px;align-items:center;margin:10px 0">'
      + (p.image?'<img src="'+esc(p.image)+'" alt="" style="width:60px;height:60px;object-fit:cover;border-radius:10px">':'<div style="width:60px;height:60px;border-radius:10px;background:rgba(127,127,127,.12);display:grid;place-items:center;font-size:1.3rem">◫</div>')
      + '<label class="btn ghost sm" style="cursor:pointer">'+(p.image?'Change photo':'Add photo')+'<input type="file" accept="image/*" hidden onchange="uploadProductPhoto(\''+esc(id)+'\',this)"></label></div>'
      + '<div class="fld"><label for="ep-name">Name</label><input id="ep-name" type="text" value="'+esc(p.name)+'"></div>'
      + '<div class="fld"><label for="ep-sku">SKU</label><input id="ep-sku" type="text" value="'+esc(p.sku)+'"></div>'
      + '<div class="fld"><label for="ep-price">Price ($)</label><input id="ep-price" type="number" inputmode="decimal" min="0" step="0.01" value="'+(p.price?(p.price/100):'')+'"></div>'
      + '<div class="fld"><label for="ep-stock">In stock</label><input id="ep-stock" type="number" inputmode="numeric" min="0" step="1" value="'+(p.stock||0)+'"></div>'
      + '<div class="fld"><label for="ep-low">Warn me when stock reaches</label><input id="ep-low" type="number" inputmode="numeric" min="0" step="1" placeholder="e.g. 3" value="'+(p.lowAt==null?'':p.lowAt)+'"></div>'
      + '<div class="mact"><button class="btn" onclick="saveProductEdit(this,\''+esc(id)+'\')">Save changes</button><button class="btn ghost" onclick="closeModal()">Cancel</button></div>'
      + '<p class="msg" id="epMsg"></p>');
  };
  window.saveProductEdit=function(btn,id){
    hideMsg('epMsg'); btn.disabled=true;
    api('products','POST',{slug:slug,action:'update',id:id,
      name:$('ep-name').value.trim(), sku:$('ep-sku').value.trim(),
      price:$('ep-price').value, stock:$('ep-stock').value,
      low_stock_at: $('ep-low').value===''?'':$('ep-low').value
    }).then(function(r){
      btn.disabled=false;
      if(r.status===200&&r.data.ok){ closeModal(); S.products=undefined; toast('Saved','ok'); loadProducts(); }
      else msg('epMsg', r.data.error||'Could not save.');
    });
  };
  window.uploadProductPhoto=function(id,input){
    var f=input.files&&input.files[0]; if(!f) return;
    toast('Uploading photo…');
    svResize(f, 800, false, function(dataUrl){
      if(!dataUrl) return toast('Could not read that image','err');
      api('product-photo','POST',{slug:slug,data:dataUrl}).then(function(r){
        if(!(r.status===200&&r.data.ok&&r.data.url)) return toast((r.data&&r.data.error)||'Upload failed','err');
        api('products','POST',{slug:slug,action:'update',id:id,image_url:r.data.url}).then(function(u){
          if(u.status===200&&u.data.ok){ closeModal(); S.products=undefined; toast('Photo added','ok'); loadProducts(); }
          else toast((u.data&&u.data.error)||'Uploaded, but could not attach it','err');
        });
      });
    });
  };
  function loadClients(){
    return api('clients?slug='+encodeURIComponent(slug)).then(function(r){
      S.clients=(r.status===200&&r.data.ok)?(r.data.clients||[]):[];
      if(S.route==='clients'||S.route==='insights') render();
    });
  }
  function loadProducts(){
    return api('products?slug='+encodeURIComponent(slug)).then(function(r){
      S.products=(r.status===200&&r.data.ok)?(r.data.products||[]):[];
      if(S.route==='inventory') render();
    });
  }

  /* ---------------- bulk select + remove (inventory / clients / staff) ---------------- */
  function bulkBar(kind){
    return '<div class="rowbtw" style="margin:4px 0 10px">'
      + '<label class="hint" style="display:flex;gap:7px;align-items:center;margin:0;cursor:pointer">'
      + '<input type="checkbox" id="chkAll-'+kind+'" onclick="bulkAll(\''+kind+'\',this)"> Select all</label>'
      + '<button class="btn danger sm" id="bulkBtn-'+kind+'" onclick="bulkRemove(\''+kind+'\')" disabled>Remove selected</button></div>';
  }
  window.bulkAll=function(kind,master){
    Array.prototype.forEach.call(document.querySelectorAll('.bchk-'+kind),function(b){ b.checked=master.checked; });
    bulkSync(kind);
  };
  window.bulkSync=function(kind){
    var boxes=document.querySelectorAll('.bchk-'+kind), n=0;
    Array.prototype.forEach.call(boxes,function(b){ if(b.checked) n++; });
    var btn=document.getElementById('bulkBtn-'+kind);
    if(btn){ btn.disabled=n===0; btn.textContent=n?('Remove selected ('+n+')'):'Remove selected'; }
    var all=document.getElementById('chkAll-'+kind);
    if(all){ all.checked = boxes.length>0 && n===boxes.length; }
  };
  window.bulkRemove=function(kind){
    var ids=[];
    Array.prototype.forEach.call(document.querySelectorAll('.bchk-'+kind),function(b){ if(b.checked) ids.push(b.getAttribute('data-id')); });
    if(!ids.length) return;
    var noun = kind==='inventory'?'product':kind==='clients'?'client':'team member';
    if(!confirm('Remove '+ids.length+' '+noun+(ids.length===1?'':'s')+'? This cannot be undone.')) return;
    if(kind==='inventory'){
      api('products','POST',{slug:slug,action:'delete',ids:ids}).then(function(r){
        if(!r.data.ok) return toast(r.data.error||'Could not remove','err');
        S.products=undefined; toast('Removed '+(r.data.removed||ids.length),'ok'); loadProducts();
      });
    } else if(kind==='clients'){
      api('clients','POST',{slug:slug,action:'delete',ids:ids}).then(function(r){
        if(!r.data.ok) return toast(r.data.error||'Could not remove','err');
        S.clients=undefined; toast('Removed '+(r.data.removed||ids.length),'ok'); loadClients();
      });
    } else {
      api('stylists','POST',{slug:slug,action:'bulkRemove',emails:ids}).then(function(r){
        if(!r.data.ok) return toast(r.data.error||'Could not remove','err');
        if(r.data.team){ S.team=r.data.team; S.seats=r.data.seats||S.seats; }
        var msg='Removed '+(r.data.removed||0);
        if(r.data.skipped&&r.data.skipped.length) msg+=' · kept owner/you';
        toast(msg,'ok'); render();
      });
    }
  };

  VIEWS.services=function(){
    var svc=(S.cfg&&S.cfg.services)||[];
    var h='<div class="card"><div class="rowbtw"><div><h2>Services &amp; prices</h2>'
     + '<p class="sub">This is the menu clients see on your booking page.</p></div>'
     + '<button class="btn ghost sm" onclick="window.open(\''+esc(S.salon.url)+'\',\'_blank\')">View my site</button></div>'
     + svcHeadRow()
     + '<div id="svcRows">'+svc.map(svcRow).join('')+'</div>'
     + '<div class="vacts"><button class="btn ghost" onclick="addSvcRow()">+ Add a service</button>'
     + '<button class="btn" onclick="saveServices(this)">Save services</button></div>'
     + '<p class="msg" id="svcMsg"></p>'
     + (svcDepOn()?'<p class="hint"><b>Deposit</b> per service: “default” uses the deposit set on the Payments screen; pick “No deposit” to skip one, or set its own $ amount or %.</p>':'')
     + '<p class="hint">Name · category · price · minutes. Leave a price blank if it varies — the menu just shows the name. Minutes is how long a booking takes (a stylist can set their own under My profile). Changes go live on your site straight away.</p>';
    return h+'</div>';
  };
  /* column labels built from the same elements as a row, so they line up at every width */
  function svcHeadRow(){
    var st=' tabindex="-1" aria-hidden="true" readonly style="border:none;background:transparent;min-height:0;padding:0 12px;font-size:.72rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--ink-soft,#7a7066);pointer-events:none';
    return '<div class="svcrow svchead" style="margin-bottom:2px">'
      + '<input class="svc-n" value="Service"'+st+'">'
      + '<input class="svc-c" value="Category"'+st+';max-width:150px">'
      + '<input class="svc-p" value="Price"'+st+';max-width:90px">'
      + '<input class="svc-m" value="Mins"'+st+';max-width:74px">'
      + (svcDepOn()?'<input value="Deposit"'+st+';max-width:200px">':'')
      + '<span style="width:34px"></span></div>';
  }
  function svcDepOn(){ return !!(S.pay&&S.pay.chargesEnabled&&me&&me.role==='admin'); }
  function svcRow(s){
    s=s||{name:'',price:'',category:'',minutes:''};
    var dep='';
    if(svcDepOn()){
      var rule=((S.pay.serviceDeposits||{})[String(s.name||'').trim().toLowerCase().replace(/\s+/g,' ')])||null;
      var t=rule?rule.type:'default', amt=rule?(rule.type==='fixed'?(rule.amount/100):rule.type==='percent'?rule.amount:''):'';
      dep='<select class="svc-dt" title="Deposit for this service" style="max-width:130px" onchange="this.nextSibling.style.display=(this.value===\'fixed\'||this.value===\'percent\')?\'\':\'none\'">'
        + '<option value="default"'+(t==='default'?' selected':'')+'>Deposit: default</option>'
        + '<option value="none"'+(t==='none'?' selected':'')+'>No deposit</option>'
        + '<option value="fixed"'+(t==='fixed'?' selected':'')+'>Deposit $</option>'
        + '<option value="percent"'+(t==='percent'?' selected':'')+'>Deposit %</option></select>'
        + '<input class="svc-da" type="number" min="0" step="1" placeholder="amt" value="'+esc(amt)+'" title="Deposit amount" style="max-width:70px'+((t==='fixed'||t==='percent')?'':';display:none')+'">';
    }
    return '<div class="svcrow">'
     + '<input class="svc-n" type="text" placeholder="e.g. Balayage" value="'+esc(s.name||'')+'">'
     + '<input class="svc-c" type="text" placeholder="e.g. Color" value="'+esc(s.category||'')+'" title="Category" style="max-width:150px">'
     + '<input class="svc-p" type="text" placeholder="$180" value="'+esc(s.price||'')+'" title="Price" style="max-width:90px">'
     + '<input class="svc-m" type="number" min="5" step="5" placeholder="30" value="'+esc(s.minutes||'')+'" title="Minutes" style="max-width:74px">'
     + dep
     + '<button class="btn ghost sm" onclick="this.parentNode.remove()" title="Remove">&times;</button></div>';
  }
  window.addSvcRow=function(){
    var d=document.createElement('div'); d.innerHTML=svcRow(null);
    $('svcRows').appendChild(d.firstChild);
  };
  window.saveServices=function(btn){
    hideMsg('svcMsg'); btn.disabled=true;
    var rows=[].slice.call(document.querySelectorAll('#svcRows .svcrow'));
    var services=rows.map(function(r){
      return {name:r.querySelector('.svc-n').value.trim(), price:r.querySelector('.svc-p').value.trim(), category:r.querySelector('.svc-c').value.trim(), minutes:r.querySelector('.svc-m').value.trim()};
    }).filter(function(x){ return x.name; });
    if(svcDepOn()){
      var deps={};
      rows.forEach(function(r){
        var n=r.querySelector('.svc-n').value.trim(), sel=r.querySelector('.svc-dt'), a=r.querySelector('.svc-da');
        if(!n||!sel||sel.value==='default') return;
        var v=parseFloat(a&&a.value); if(!isFinite(v)||v<0) v=0;
        deps[n]={type:sel.value, amount: sel.value==='fixed'?Math.round(v*100):Math.round(v)};
      });
      api('payments','POST',{slug:slug,serviceDeposits:deps}).then(function(r){
        if(r.status===200&&r.data.ok){ S.pay=r.data.payments; }
        else toast((r.data&&r.data.error)||'Deposits per service didn\'t save','err');
      });
    }
    saveSite({services:services}, btn, 'svcMsg', 'Menu saved — it is live on your site now.');
  };

  VIEWS.site=function(){
    /* The "My website" tab now opens the full-screen visual editor (studio.html),
       the Google-Sites-style editor. Same login/session carries over. The old
       form-based editor below is left in place as dead code (never reached) so
       this stays a one-line change on an actively-edited file — safe to delete later. */
    location.href='/studio.html';
    return '<div class="card"><h2>Opening your website editor…</h2><p class="sub">Taking you to your live site so you can edit it. <a href="/studio.html">Click here</a> if it doesn\'t open.</p></div>';
    var c=S.cfg||{};
    var cur=c.theme||'classic-cream';
    var h='<div class="card"><div class="rowbtw"><div><h2>My website</h2>'
     + '<p class="sub">Make it yours. Everything here updates your live booking page.</p></div>'
     + '<button class="btn sm" onclick="window.open(\''+esc(S.salon.url)+'\',\'_blank\')">Open site</button></div>'
     + '<p class="hint">Your address: <a href="'+esc(S.salon.url)+'" target="_blank" rel="noopener">'+esc(S.salon.url)+'</a> '
     + '<button class="btn ghost sm" onclick="copyLink()">Copy</button></p>'
     + '<div class="fld"><label for="st-name">Salon name</label><input id="st-name" type="text" maxlength="120" value="'+esc(c.name||S.salon.name)+'"></div>'
     + '<div class="fld"><label for="st-tag">Tagline</label><input id="st-tag" type="text" maxlength="200" placeholder="e.g. Colour, balayage &amp; care" value="'+esc(c.tagline||'')+'"></div>'
     + '<div class="fld"><label for="st-theme">Theme</label><select id="st-theme">'+'<option value="classic-cream"'+(cur==='classic-cream'?' selected':'')+'>Classic Cream</option>'+'<option value="midnight"'+(cur==='midnight'?' selected':'')+'>Midnight</option>'+'<option value="rose-gold"'+(cur==='rose-gold'?' selected':'')+'>Rose Gold</option>'+'<option value="sage-spa"'+(cur==='sage-spa'?' selected':'')+'>Sage Spa</option>'+'<option value="bold-noir"'+(cur==='bold-noir'?' selected':'')+'>Bold Noir</option>'+'<option value="ocean"'+(cur==='ocean'?' selected':'')+'>Ocean</option>'+'</select></div>'
     + '<div class="fld"><label for="st-accent">Accent colour</label>'
     + '<div class="accentrow"><input id="st-accent" type="color" value="'+esc(/^#[0-9a-fA-F]{6}$/.test(c.accent||'')?c.accent:'#a8836a')+'">'
     + '<span class="hint" style="margin:0">Buttons, links and highlights on your site.</span></div></div>'
     + '<div class="fld"><label for="st-hours">Hours</label><input id="st-hours" type="text" maxlength="200" placeholder="e.g. Tue–Sat 9–5, closed Sun &amp; Mon" value="'+esc(c.hours||'')+'"></div>'
     + '<div class="fld"><label for="st-insta">Instagram</label><input id="st-insta" type="text" maxlength="60" placeholder="yoursalon" value="'+esc(String(c.instagram||'').replace(/^@+/,''))+'"></div>'
     + '<div class="fld"><label for="st-address">Address</label><input id="st-address" type="text" maxlength="200" placeholder="e.g. 12 High Street, Springfield" value="'+esc(c.address||'')+'">'
     + '<span class="hint">Goes on every confirmation and reminder email so clients know where to come.</span></div>'
     + '<div class="vacts"><button class="btn" onclick="saveSiteBasics(this)">Save changes</button>'
     + '<button class="btn ghost" onclick="go(\'services\')">Edit services</button></div>'
     + '<p class="msg" id="siteMsg"></p>';
    h+='</div>';

    /* ----- Header & logo (Google Sites-style header controls) ----- */
    h+='<div class="card"><h2>Header &amp; logo</h2>'
     + '<p class="sub">The top of your site — your logo, the big headline, and the photo behind it.</p>'
     + '<div class="fld"><label for="st-herotitle">Headline</label>'
     + '<input id="st-herotitle" type="text" maxlength="120" placeholder="Defaults to your salon name" value="'+esc(c.heroTitle||'')+'">'
     + '<span class="hint">The large text at the top of your homepage. Leave blank to show your salon name.</span></div>'
     + '<div class="fld"><label>Logo</label><div class="mediarow">'
     + (c.logo ? '<img class="mthumb" src="'+esc(c.logo)+'" alt="Your logo">' : '<span class="hint" style="margin:0">No logo yet — your salon name shows instead.</span>')
     + '<label class="btn ghost sm upl">'+(c.logo?'Replace logo':'Upload logo')+'<input type="file" accept="image/*" style="display:none" onchange="svMediaUpload(this,\'logo\')"></label>'
     + (c.logo ? '<button class="btn ghost sm" onclick="svMediaRemove(this,\'logo\')">Remove</button>' : '')
     + '</div><span class="hint">Shows in the header next to your name. PNG with a transparent background looks best.</span></div>'
     + '<div class="fld"><label>Header photo</label><div class="mediarow">'
     + (c.heroImage ? '<img class="mthumb wide" src="'+esc(c.heroImage)+'" alt="Header photo">' : '<span class="hint" style="margin:0">No header photo — your theme colour shows instead.</span>')
     + '<label class="btn ghost sm upl">'+(c.heroImage?'Replace photo':'Upload photo')+'<input type="file" accept="image/*" style="display:none" onchange="svMediaUpload(this,\'hero\')"></label>'
     + (c.heroImage ? '<button class="btn ghost sm" onclick="svMediaRemove(this,\'hero\')">Remove</button>' : '')
     + '</div><span class="hint">A wide shot of your space or your best work, shown full-width behind your headline.</span></div>'
     + '<div class="vacts"><button class="btn" onclick="saveHeader(this)">Save header</button></div>'
     + '<p class="msg" id="hdrMsg"></p></div>';

    /* ----- Photos: full gallery manager ----- */
    var ph=(c.photos||[]).filter(function(u){return /^https:\/\//.test(String(u));});
    h+='<div class="card"><div class="rowbtw"><div><h2>Photos</h2>'
     + '<p class="sub">Your gallery — up to eight shots of your work or your space.</p></div>'
     + '<span class="hint" style="margin:0">'+ph.length+' of 8</span></div>'
     + '<div class="pgrid" id="pGrid">'
     + ph.map(function(u,i){
         return '<div class="pcell"><img src="'+esc(u)+'" alt="Photo '+(i+1)+'" loading="lazy">'
          + '<div class="pacts">'
          + '<button class="pbtn" title="Move earlier" '+(i===0?'disabled':'')+' onclick="svPhotoMove('+i+',-1)">&#8592;</button>'
          + '<button class="pbtn" title="Move later" '+(i===ph.length-1?'disabled':'')+' onclick="svPhotoMove('+i+',1)">&#8594;</button>'
          + '<button class="pbtn del" title="Remove" onclick="svPhotoDel('+i+')">&times;</button>'
          + '</div></div>';
       }).join('')
     + (ph.length<8 ? '<label class="pcell padd"><span>+</span>Add photos<input type="file" accept="image/*" multiple style="display:none" onchange="svPhotoAdd(this)"></label>' : '')
     + '</div>'
     + '<p class="msg" id="phMsg"></p>'
     + '<p class="hint">The first photo leads your gallery. Changes go live on your site straight away.</p></div>';

    var x=S.extra||{};
    h+='<div class="card"><h2>About &amp; social</h2><p class="sub">Tell clients who you are, and point them at your other pages.</p>'
     + '<div class="fld"><label for="st-about">About your salon</label>'
     + '<textarea id="st-about" rows="4" maxlength="1200" placeholder="A few lines about your salon — what you are known for, who you look after.">'+esc(x.about||'')+'</textarea></div>'
     + '<div class="fld"><label for="st-fb">Facebook</label><input id="st-fb" type="text" maxlength="80" placeholder="yoursalon" value="'+esc(x.facebook||'')+'"></div>'
     + '<div class="fld"><label for="st-tw">X / Twitter</label><input id="st-tw" type="text" maxlength="80" placeholder="yoursalon" value="'+esc(x.twitter||'')+'"></div>'
     + '<div class="fld"><label for="st-pin">Pinterest</label><input id="st-pin" type="text" maxlength="80" placeholder="yoursalon" value="'+esc(x.pinterest||'')+'"></div>'
     + '<div class="fld"><label for="st-yelp">Yelp</label><input id="st-yelp" type="text" maxlength="80" placeholder="yoursalon-city" value="'+esc(x.yelp||'')+'"></div>'
     + '<div class="fld"><label for="st-ext">Another website of yours</label><input id="st-ext" type="text" maxlength="200" placeholder="https://…" value="'+esc(x.externalWebsite||'')+'"></div>'
     + '<div class="vacts"><button class="btn" onclick="saveAboutSocial(this)">Save about &amp; social</button></div>'
     + '<p class="msg" id="socMsg"></p>'
     + '<p class="hint">Paste a full link or just the handle — either works.</p></div>';

    function tog(id,key,label,note){
      var on = x[key]===undefined ? true : !!x[key];
      return '<div class="fld"><label class="chkrow"><input type="checkbox" id="'+id+'"'+(on?' checked':'')+'> '+esc(label)+'</label>'
           + '<p class="hint" style="margin-top:4px">'+esc(note)+'</p></div>';
    }
    h+='<div class="card"><h2>What shows on your site</h2><p class="sub">Turn sections on or off. Saved changes show on your site straight away.</p>'
     + tog('tg-gallery','showGallery','Show my photo gallery','Your work photos on the booking page.')
     + tog('tg-team','showTeam','Let clients request a stylist','Adds a "who would you like?" picker to your booking form.')
     + tog('tg-svcvis','servicesVisual','Show prices next to services','Turn off if your pricing varies by consultation.')
     + '<div class="vacts"><button class="btn" onclick="saveToggles(this)">Save</button></div>'
     + '<p class="msg" id="togMsg"></p></div>';
    return h;
  };

  /* ---------------- website media: resize + upload + manage ---------------- */
  /* Client-side resize keeps uploads fast: gallery/hero -> 1600px JPEG,
     logo -> 600px (PNG kept so transparency survives). */
  function svResize(file, maxW, keepPng, cb){
    var rd=new FileReader();
    rd.onload=function(){
      var img=new Image();
      img.onload=function(){
        var w=img.width,hh=img.height;
        if(w>maxW){ hh=Math.round(hh*maxW/w); w=maxW; }
        var cv=document.createElement('canvas'); cv.width=w; cv.height=hh;
        cv.getContext('2d').drawImage(img,0,0,w,hh);
        var png=keepPng&&/png$/i.test(file.type);
        cb(cv.toDataURL(png?'image/png':'image/jpeg',png?undefined:0.85));
      };
      img.onerror=function(){ cb(null); };
      img.src=rd.result;
    };
    rd.onerror=function(){ cb(null); };
    rd.readAsDataURL(file);
  }
  function svUpload(kind,dataUrl){
    return api('site-photo','POST',{slug:slug,data:dataUrl,kind:kind});
  }
  function svPhotos(){ return ((S.cfg&&S.cfg.photos)||[]).filter(function(u){return /^https:\/\//.test(String(u));}); }
  function svSavePhotos(arr,msgId){
    return api('site-edit','POST',{slug:slug,fields:{photos:arr}}).then(function(r){
      if(r.status===200&&r.data&&r.data.ok){ S.cfg=Object.assign({},S.cfg||{},{photos:arr}); render(); }
      else { msg(msgId,(r.data&&r.data.error)||'Could not save. Try again.'); }
      return r;
    });
  }
  window.svPhotoDel=function(i){
    var arr=svPhotos(); arr.splice(i,1);
    svSavePhotos(arr,'phMsg');
  };
  window.svPhotoMove=function(i,dir){
    var arr=svPhotos(); var j=i+dir;
    if(j<0||j>=arr.length) return;
    var t=arr[i]; arr[i]=arr[j]; arr[j]=t;
    svSavePhotos(arr,'phMsg');
  };
  window.svPhotoAdd=function(input){
    var files=[].slice.call(input.files||[]); input.value='';
    if(!files.length) return;
    var room=8-svPhotos().length;
    if(room<=0){ return msg('phMsg','Photo limit reached (8). Remove one first.'); }
    files=files.slice(0,room);
    msg('phMsg','Uploading '+files.length+' photo(s)…',true);
    var done=0,fail=0;
    (function next(){
      var f=files.shift();
      if(!f){
        if(fail){ msg('phMsg',done+' uploaded, '+fail+' failed — try those again.'); } else { hideMsg('phMsg'); }
        render(); return;
      }
      svResize(f,1600,false,function(du){
        if(!du){ fail++; return next(); }
        svUpload('gallery',du).then(function(r){
          if(r.status===200&&r.data&&r.data.ok&&r.data.url){
            done++;
            var arr=svPhotos(); arr.push(r.data.url);
            S.cfg=Object.assign({},S.cfg||{},{photos:arr});
          } else { fail++; }
          msg('phMsg','Uploading… '+done+' done'+(fail?', '+fail+' failed':''),true);
          next();
        });
      });
    })();
  };
  window.saveHeader=function(btn){
    hideMsg('hdrMsg'); btn.disabled=true;
    api('site-edit','POST',{slug:slug,fields:{heroTitle:$('st-herotitle').value.trim()}}).then(function(r){
      btn.disabled=false;
      if(r.status===200&&r.data&&r.data.ok){
        S.cfg=Object.assign({},S.cfg||{},{heroTitle:$('st-herotitle').value.trim()});
        msg('hdrMsg','Saved — your header is updated.',true);
      } else {
        msg('hdrMsg',(r.data&&r.data.error)||'Could not save. Try again.');
      }
    });
  };
  window.svMediaUpload=function(input,kind){
    var f=(input.files||[])[0]; input.value='';
    if(!f) return;
    msg('hdrMsg','Uploading…',true);
    svResize(f, kind==='logo'?600:1800, kind==='logo', function(du){
      if(!du){ return msg('hdrMsg','Could not read that image — try another file.'); }
      svUpload(kind,du).then(function(r){
        if(r.status===200&&r.data&&r.data.ok&&r.data.url){
          var patch={}; patch[kind==='logo'?'logo':'heroImage']=r.data.url;
          S.cfg=Object.assign({},S.cfg||{},patch);
          hideMsg('hdrMsg'); render();
        } else {
          msg('hdrMsg',(r.data&&r.data.error)||'Upload failed. Try again.');
        }
      });
    });
  };
  window.svMediaRemove=function(btn,kind){
    btn.disabled=true;
    var key=kind==='logo'?'logo':'heroImage';
    var fields={}; fields[key]='';
    api('site-edit','POST',{slug:slug,fields:fields}).then(function(r){
      if(r.status===200&&r.data&&r.data.ok){
        var patch={}; patch[key]='';
        S.cfg=Object.assign({},S.cfg||{},patch); render();
      } else {
        btn.disabled=false;
        msg('hdrMsg',(r.data&&r.data.error)||'Could not remove. Try again.');
      }
    });
  };
  window.saveSiteBasics=function(btn){
    hideMsg('siteMsg');
    var name=$('st-name').value.trim();
    if(!name){ return msg('siteMsg','Your salon needs a name.'); }
    btn.disabled=true;
    var fields={
      name:name,
      tagline:$('st-tag').value.trim(),
      theme:$('st-theme').value,
      accent:$('st-accent').value,
      hours:$('st-hours').value.trim(),
      instagram:$('st-insta').value.trim().replace(/^@+/,''),
      address:$('st-address').value.trim()
    };
    /* header card fields save with the same button when present */
    var ht=$('st-herotitle'); if(ht){ fields.heroTitle=ht.value.trim(); }
    saveSite(fields, btn, 'siteMsg', 'Saved — your site is updated.');
  };
  window.saveAboutSocial=function(btn){
    hideMsg('socMsg'); btn.disabled=true;
    saveSite({
      about:$('st-about').value.trim(),
      facebook:$('st-fb').value.trim(),
      twitter:$('st-tw').value.trim(),
      pinterest:$('st-pin').value.trim(),
      yelp:$('st-yelp').value.trim(),
      externalWebsite:$('st-ext').value.trim()
    }, btn, 'socMsg', 'Saved.');
  };
  window.saveToggles=function(btn){
    hideMsg('togMsg'); btn.disabled=true;
    saveSite({
      showGallery:$('tg-gallery').checked,
      showTeam:$('tg-team').checked,
      servicesVisual:$('tg-svcvis').checked
    }, btn, 'togMsg', 'Saved.');
  };
  /* Shared save: writes through /api/site-edit, which checks the session,
     allow-lists the fields and adds the registry token server-side. */
  function saveSite(fields, btn, msgId, okText){
    api('site-edit','POST',{slug:slug,fields:fields}).then(function(r){
      if(btn) btn.disabled=false;
      if(r.status===200&&r.data.ok){
        S.cfg=Object.assign({},S.cfg||{},r.data.fields||fields);
        if(r.data.patch) S.extra=Object.assign({},S.extra||{},r.data.patch);
        applySalon(S.cfg);
        toast(okText,'ok');
        render();
      } else {
        msg(msgId, r.data.error||'Could not save that — try again.');
      }
    });
  }
  window.copyLink=function(){
    try{ navigator.clipboard.writeText(S.salon.url); toast('Link copied','ok'); }
    catch(e){ toast('Copy failed — select the link instead','err'); }
  };

  /* ---------------- booking actions ---------------- */
  window.openBooking=function(id){
    var b=S.bookings.filter(function(x){return String(x.id)===String(id);})[0];
    if(!b) return;
    var phone=String(b.phone||'').replace(/[^\d+]/g,'');
    var ns=(me&&me.role==='admin'&&S.noshowBy)?S.noshowBy[String(b.id)]:null;
    var nsButtons='';
    if(ns){
      var d=ns.deposit||{}, pol=ns.policy||{}, done=ns.fee&&(ns.fee.status==='charged'||ns.fee.status==='waived'||ns.fee.status==='covered');
      var late=ns.noShow||ns.lateCancel||b.rawStatus==='no_show';
      var btns=[];
      if(late && pol.feeCents && d.hasCard && !done) btns.push('<button class="btn" onclick="nsAct(\''+esc(b.id)+'\',\'charge\')">Charge no-show fee</button>','<button class="btn ghost" onclick="nsAct(\''+esc(b.id)+'\',\'waive\')">Waive fee</button>');
      if(d.status==='paid') btns.push('<button class="btn ghost" onclick="nsAct(\''+esc(b.id)+'\',\'refund\')">Refund deposit</button>');
      if(btns.length) nsButtons='<div class="mact" style="margin-bottom:8px">'+btns.join('')+'</div>';
    }
    var h='<h3>'+esc(b.name||'Client')+'</h3><p class="msub">'+esc(b.when||'Time TBD')+'</p>'
     + '<div class="fgrid">'
     + '<dt>Service</dt><dd>'+esc(b.service||'Appointment')+'</dd>'
     + (b.stylist?'<dt>Stylist</dt><dd>'+esc(b.stylist)+'</dd>':'')
     + (b.phone?'<dt>Phone</dt><dd><a href="tel:'+esc(phone)+'">'+esc(b.phone)+'</a></dd>':'')
     + (b.email?'<dt>Email</dt><dd><a href="mailto:'+esc(b.email)+'">'+esc(b.email)+'</a></dd>':'')
     + (b.message?'<dt>Note</dt><dd>'+esc(b.message)+'</dd>':'')
     + '<dt>Status</dt><dd>'+esc(b.status||'new')+'</dd>'
     + (b.posPaid?'<dt>Paid</dt><dd>'+centsFmt(b.posPaidCents||0)+(b.posTipCents?' (incl. '+centsFmt(b.posTipCents)+' tip)':'')+(b.posMethod==='cash'?' · cash':b.posMethod==='other'?' · other':'')+'</dd>':'')
     + (ns?'<dt>No-show protection</dt><dd>'+nsChips(ns)+'</dd>':'')
     + '</div>' + nsButtons + '<div class="mact">'
     + (!b.posPaid?'<button class="btn" onclick="posFromBooking(\''+esc(b.id)+'\')">$ Checkout</button>':'')
     + '<button class="btn'+(b.posPaid?'':' ghost')+'" onclick="setBooking(\''+esc(b.id)+'\',\'confirmed\')">Confirm</button>'
     + '<button class="btn ghost" onclick="setBooking(\''+esc(b.id)+'\',\'done\')">Done</button>'
     + (b.source==='supabase'&&(b.rawStatus==='pending'||b.rawStatus==='confirmed')&&Date.parse(b.startsAt)>Date.now()-3600000?'<button class="btn ghost" onclick="openReschedule(\''+esc(b.id)+'\')">Reschedule</button>':'')
     + '<button class="btn ghost" onclick="setBooking(\''+esc(b.id)+'\',\'canceled\')">Cancel</button>'
     + (b.source==='supabase'&&b.rawStatus!=='no_show'?'<button class="btn ghost" onclick="setBooking(\''+esc(b.id)+'\',\'no_show\')">No-show</button>':'')
     + (me&&me.role==='admin'?'<button class="btn ghost danger" onclick="setBooking(\''+esc(b.id)+'\',\'delete\')">Delete</button>':'')
     + '<button class="btn ghost" onclick="closeModal()">Close</button></div>';
    openModal(h);
  };
  /* ---- move a booking (owner: any time/stylist; stylist: her own, any time) ---- */
  window.openReschedule=function(id){
    var b=(S.bookings||[]).filter(function(x){return String(x.id)===String(id);})[0]; if(!b) return;
    if(!S.calx){ loadCalExtra().then(function(){ openReschedule(id); }); return openModal('<h3>Reschedule</h3><p class="msub">One second…</p>'); }
    var st=new Date(b.startsAt), en=new Date(b.endsAt||b.startsAt), mins=Math.max(5,Math.round((en-st)/60000)||30);
    var staff=calStaff().filter(function(x){return x.id;});
    var isAdmin=me&&me.role==='admin';
    var dmin=calISO(Date.now()), dmax=calISO(Date.now()+2*365*864e5);
    var h='<h3>Reschedule '+esc(b.name||'booking')+'</h3><p class="msub">Now: '+esc(b.when||'')+(b.stylist?' with '+esc(b.stylist):'')+' · '+esc(b.service||'')+'</p>'
      + '<div class="frow"><div class="fld"><label for="rs-date">New date</label><input id="rs-date" type="date" min="'+dmin+'" max="'+dmax+'" value="'+calISO(st.getTime())+'"></div>'
      + '<div class="fld"><label for="rs-time">New time</label><input id="rs-time" type="time" step="300" value="'+calHM(st.getHours()*60+st.getMinutes())+'"></div>'
      + '<div class="fld"><label for="rs-min">Minutes</label><input id="rs-min" type="number" min="5" step="5" value="'+mins+'"></div></div>'
      + (isAdmin&&staff.length>1?'<div class="fld"><label for="rs-sty">With</label><select id="rs-sty">'+staff.map(function(x){return '<option value="'+esc(x.id)+'"'+(x.id===b.stylistId?' selected':'')+'>'+esc(x.name)+(x.invited?' (invited)':'')+'</option>';}).join('')+'</select></div>':'')
      + (b.email?'<label class="chkrow" style="margin-top:12px"><input type="checkbox" id="rs-notify" checked> Email '+esc((b.name||'the client').split(' ')[0])+' the new time</label>':'<p class="hint">No email on file — let the client know yourself.</p>')
      + '<div class="mact"><button class="btn" onclick="saveReschedule(this,\''+esc(b.id)+'\')">Move booking</button><button class="btn ghost" onclick="openBooking(\''+esc(b.id)+'\')">Back</button></div><p class="msg" id="rsMsg"></p>';
    openModal(h);
  };
  window.saveReschedule=function(btn,id){
    hideMsg('rsMsg');
    if(!goodDate($('rs-date').value)) return msg('rsMsg','That date doesn\'t look right — pick it from the calendar.');
    if(!$('rs-time').value) return msg('rsMsg','Pick the new time.');
    btn.disabled=true; btn.textContent='Moving…';
    api('booking-reschedule','POST',{slug:slug,id:id,date:$('rs-date').value,time:$('rs-time').value,minutes:Number($('rs-min').value)||0,
      stylistId:$('rs-sty')?$('rs-sty').value:undefined,notify:!!($('rs-notify')&&$('rs-notify').checked)}).then(function(r){
      btn.disabled=false; btn.textContent='Move booking';
      if(!(r.status===200&&r.data.ok)) return msg('rsMsg',(r.data&&r.data.error)||'Could not move it.');
      closeModal(); toast('Moved to '+r.data.when+(r.data.notified?' — client emailed':''),'ok');
      var d=new Date(r.data.startsAt); calState().date=calDay(d.getTime()); calState().highlight=id;
      loadBookings();
    });
  };
  window.setBooking=function(id,status){
    if(status==='delete' && !confirm('Permanently delete this booking?')) return;
    if(status==='canceled'){
      var bk=(S.bookings||[]).filter(function(x){return String(x.id)===String(id);})[0]||{};
      if(!confirm('Cancel '+(bk.name||'this client')+'\'s booking'+(bk.when?' on '+bk.when:'')+'?'+(bk.email?'\n\nThey\'ll get a cancellation email.':''))) return;
    }
    api('booking-status','POST',{slug:slug,id:id,status:status}).then(function(r){
      closeModal();
      if(!r.data.ok) return toast(r.data.error||'Could not update that booking','err');
      toast(r.data.refunded?'Cancelled — their deposit was refunded':(r.data.refundError||(status==='no_show'?'Marked as a no-show':'Booking updated')), r.data.refundError?'err':'ok');
      loadBookings(); loadNoshow();
    });
  };

  /* ---------------- staff actions ---------------- */
  window.addStylist=function(){
    hideMsg('addMsg');
    api('stylists','POST',{slug:slug,name:$('ns-name').value.trim(),
      email:$('ns-email').value.trim(),phone:$('ns-phone').value.trim()}).then(function(r){
      if(r.data.ok){
        var how = r.data.emailSent&&r.data.textSent?'by email and text'
          : r.data.emailSent?'by email' : r.data.textSent?'by text' : '— sending hiccuped, use Resend below';
        toast('Added! Invite sent '+how,'ok');
        S.team=r.data.team||S.team; S.seats=r.data.seats||S.seats;
        S.avail=undefined; loadAvailability(); loadCalExtra();
        render();
      } else {
        msg('addMsg', r.data.error||'Could not add them — try again.');
        if(r.data.seats){ S.seats=r.data.seats; }
      }
    });
  };
  window.resendInvite=function(email,btn){
    btn.disabled=true;
    api('stylists','POST',{slug:slug,action:'resend',email:email}).then(function(r){
      btn.disabled=false;
      toast(r.data.ok?'Invite resent':(r.data.error||'Could not resend'), r.data.ok?'ok':'err');
    });
  };
  /* Commission <-> independent. Only the owner can move this: it decides
     whose bank account the card money lands in. Switching back to
     commission leaves their Stripe account connected but unused, so it
     costs them nothing to be switched back and forth. */
  window.setPayType=function(email,sel){
    var val=sel.value; sel.disabled=true;
    api('stylists','POST',{slug:slug,action:'setPayType',email:email,payType:val}).then(function(r){
      sel.disabled=false;
      if(r.status===200&&r.data.ok){
        S.team=r.data.team||S.team; S.seats=r.data.seats||S.seats;
        toast(val==='independent'?'Now takes their own payments':'Now paid through the salon','ok');
      } else {
        toast((r.data&&r.data.error)||'Could not change that','err');
      }
      render();
    });
  };
  /* Whether this person may put salon retail on a checkout. Separate from
     how they get paid — a booth renter can sell the salon's products and
     square up with the owner afterwards. */
  window.setCanSell=function(email,sel){
    var on = sel.value==='yes'; sel.disabled=true;
    api('stylists','POST',{slug:slug,action:'setCanSell',email:email,canSell:on}).then(function(r){
      sel.disabled=false;
      if(r.status===200&&r.data.ok){
        S.team=r.data.team||S.team; S.seats=r.data.seats||S.seats;
        toast(on?'Can sell products':'Products switched off','ok');
      } else {
        toast((r.data&&r.data.error)||'Could not change that','err');
      }
      render();
    });
  };
  window.removeStylist=function(email,name){
    if(!confirm('Remove '+name+' from the portal? Their seat frees up immediately.')) return;
    api('stylists','POST',{slug:slug,action:'remove',email:email}).then(function(r){
      if(!r.data.ok) return toast(r.data.error||'Could not remove','err');
      S.team=r.data.team||S.team; S.seats=r.data.seats||S.seats;
      toast('Removed','ok'); render();
    });
  };

  /* ---------------- payments actions ---------------- */
  window.doConnect=function(btn){
    hideMsg('payMsg');
    var original=btn.textContent;
    btn.disabled=true; btn.textContent='Opening Stripe…';
    /* The endpoint can hang; never leave the button stuck with no explanation. */
    var done=false;
    var timer=setTimeout(function(){
      if(done) return;
      done=true; btn.disabled=false; btn.textContent=original;
      msg('payMsg','Stripe did not respond. This usually means payments are not switched on for the platform yet — we are on it.',false);
    },20000);
    api('connect-onboard','POST',{slug:slug}).then(function(r){
      if(done) return;
      done=true; clearTimeout(timer);
      if(r.status===200 && r.data.ok && r.data.url){ location.href=r.data.url; return; }
      btn.disabled=false; btn.textContent=original;
      msg('payMsg', r.data.error||'Could not open Stripe setup.', false);
    });
  };
  window.savePayments=function(btn){
    hideMsg('payMsg'); btn.disabled=true;
    var type=$('pay-type').value==='percent'?'percent':'fixed';
    var raw=parseFloat($('pay-amount').value); if(!isFinite(raw)||raw<0) raw=0;
    var amount = type==='percent'?Math.round(raw):Math.round(raw*100);
    var fee=parseFloat(($('pay-fee')||{}).value); if(!isFinite(fee)||fee<0) fee=0;
    api('payments','POST',{slug:slug,depositEnabled:$('pay-enabled').checked,
      depositType:type,depositAmount:amount,
      noShowFeeEnabled:!!($('pay-fee-on')&&$('pay-fee-on').checked), noShowFeeCents:Math.round(fee*100),
      cancelWindowHours:parseInt(($('pay-window')||{}).value,10), cardOnFile:($('pay-card')||{}).value||'optional',
      passCardFee:!!($('pay-passfee')&&$('pay-passfee').checked)}).then(function(r){
      btn.disabled=false;
      if(r.status===200&&r.data.ok){ S.pay=r.data.payments; toast('Saved','ok'); render(); }
      else msg('payMsg', r.data.error||'Could not save that.', false);
    });
  };

  /* ---------------- billing actions ---------------- */
  /* Before a card goes in, the owner sees the deal in plain words and ticks
     the box — that tick is what makes the no-refund terms stick. */
  window.startTrial=function(btn){
    var planName={studio:'Studio',pro:'Studio Pro',elite:'Studio Elite'}[(S.pay&&S.pay.plan)||'']||'your plan';
    openModal('<h3>Start your 30-day free trial</h3>'
      + '<p class="msub">Here\'s the deal, in plain words:</p>'
      + '<ul style="margin:8px 0 14px 18px;padding:0;line-height:1.6">'
      + '<li>The next 30 days are free. Nothing is charged until day 31.</li>'
      + '<li>From day 31, '+esc(planName)+' bills monthly, in advance, on the card you add, until you cancel.</li>'
      + '<li>Cancel any time from Account — you won\'t be charged again.</li>'
      + '<li><b>All payments are final. There are no refunds</b> — not for the month you cancel in, unused time, or accidental renewals.</li>'
      + '</ul>'
      + '<label class="chkrow"><input type="checkbox" id="trialAgree"><span>I have read and agree to the <a href="https://salonvine.com/terms" target="_blank" rel="noopener">Terms of Service</a>, including the no-refund policy.</span></label>'
      + '<div class="mact"><button class="btn" onclick="startTrialGo(this)">Continue to add a card</button><button class="btn ghost" onclick="closeModal()">Not now</button></div><p class="msg" id="trialMsg"></p>');
  };
  window.startTrialGo=function(btn){
    hideMsg('trialMsg');
    if(!$('trialAgree').checked) return msg('trialMsg','Tick the box to agree to the terms first.');
    btn.disabled=true;
    api('create-checkout-session','POST',{slug:slug,plan:(S.pay&&S.pay.plan)||'',terms:true}).then(function(r){
      if(r.data.ok&&r.data.url){ location.href=r.data.url; return; }
      btn.disabled=false; msg('trialMsg',r.data.error||'Could not start checkout');
    });
  };
  window.openBillingPortal=function(btn){
    if(btn) btn.disabled=true;
    api('billing-portal','POST',{slug:slug}).then(function(r){
      if(r.data.ok&&r.data.url){ location.href=r.data.url; return; }
      if(btn) btn.disabled=false; toast(r.data.error||'Could not open billing','err');
    });
  };
  window.redeemPromo=function(btn){
    hideMsg('promoMsg');
    var code=($('promo-code')||{}).value||'';
    if(!code.trim()) return msg('promoMsg','Type your code first.');
    btn.disabled=true;
    api('promo-redeem','POST',{slug:slug,code:code.trim()}).then(function(r){
      btn.disabled=false;
      if(!(r.status===200&&r.data.ok)) return msg('promoMsg',(r.data&&r.data.error)||'That code isn’t valid.');
      S.billing=r.data.billing; toast('Code applied — free forever','ok'); render();
    });
  };
  window.upgradePlan=function(){
    if(S.billing&&S.billing.status==='comped'){ toast('Your plan is free forever. To switch plans, email hello@salonvine.com.','ok'); return; }
    api('billing-status?slug='+encodeURIComponent(slug)).then(function(bs){
      var b=bs.data&&bs.data.billing;
      var has=b&&['trialing','active','past_due'].indexOf(b.status)!==-1;
      if(has) openBillingPortal(null); else window.startTrial(null);
    });
  };

  /* ---------------- loaders ---------------- */
  function loadBookings(){
    return api('bookings?slug='+encodeURIComponent(slug)).then(function(r){
      if(r.status===200) S.bookings=r.data.bookings||[];
      render();
    });
  }
  function loadTeam(){
    return api('stylists?slug='+encodeURIComponent(slug)).then(function(r){
      if(r.status===200&&r.data.ok){ S.team=r.data.team||[]; S.seats=r.data.seats||null; }
      render();
    });
  }
  /* No-show protection: deposit / card / fee state per appointment */
  function loadNoshow(){
    if(!me||me.role!=='admin') return Promise.resolve();
    return api('noshow-list?slug='+encodeURIComponent(slug)).then(function(r){
      S.noshow=(r.status===200&&r.data.ok)?(r.data.items||[]):[];
      S.noshowBy={}; S.noshow.forEach(function(x){ S.noshowBy[x.id]=x; });
      if(S.route==='payments') render();
    });
  }
  function nsChips(x){
    var d=x.deposit||{}, out=[];
    if(d.status==='paid') out.push('<span class="chip live">Deposit '+centsFmt(d.cents)+'</span>');
    else if(d.status==='refunded') out.push('<span class="chip mock">Deposit refunded</span>');
    else if(d.status==='pending') out.push('<span class="chip warnc">Deposit not paid</span>');
    if(d.hasCard) out.push('<span class="chip">Card •••• '+esc(d.cardLast4||'')+'</span>');
    if(x.noShow) out.push('<span class="chip warnc">No-show</span>');
    else if(x.lateCancel) out.push('<span class="chip warnc">Late cancel</span>');
    else if(x.cancelledBy) out.push('<span class="chip mock">Cancelled in time</span>');
    if(x.fee){
      out.push(x.fee.status==='charged'?'<span class="chip live">Fee '+centsFmt(x.fee.cents)+' charged</span>'
        : x.fee.status==='waived'?'<span class="chip mock">Fee waived</span>'
        : x.fee.status==='covered'?'<span class="chip mock">Fee covered by deposit</span>'
        : '<span class="chip warnc">Fee failed</span>');
    }
    return out.join(' ');
  }
  window.nsAct=function(id,action){
    var x=S.noshowBy&&S.noshowBy[id]; if(!x) return;
    var pol=x.policy||{}, kept=(x.deposit&&x.deposit.status==='paid')?(x.deposit.cents||0):0;
    var ask = action==='charge'
      ? 'Charge '+esc(x.client)+' the no-show fee?\n\nFee '+centsFmt(pol.feeCents||0)+(kept?' − deposit already kept '+centsFmt(kept):'')+' = '+centsFmt(Math.max(0,(pol.feeCents||0)-kept))+' to the card ending '+(x.deposit.cardLast4||'••••')+'.'
      : action==='refund' ? 'Refund the '+centsFmt(x.deposit.cents||0)+' deposit to '+x.client+'\'s card?'
      : 'Waive the fee for '+x.client+'? Nothing will be charged.';
    if(!confirm(ask)) return;
    api('noshow-charge','POST',{slug:slug,id:id,action:action}).then(function(r){
      closeModal();
      if(r.data&&r.data.ok){ toast(r.data.message||(action==='refund'?'Deposit refunded':action==='waive'?'Fee waived':'Charged'),'ok'); }
      else toast((r.data&&r.data.error)||'That didn\'t go through','err');
      loadNoshow(); if(action==='refund'){ S.sales=undefined; loadSales(); }
    });
  };

  function loadPayments(){
    return api('payments?slug='+encodeURIComponent(slug)).then(function(r){
      if(r.status===200&&r.data.ok) S.pay=r.data.payments;
      render();
    });
  }
  function loadExtra(){
    return api('site-extra?slug='+encodeURIComponent(slug)).then(function(r){
      S.extra = (r.status===200 && r.data.ok) ? (r.data.extra||{}) : {};
      render();
    });
  }
  function loadBilling(){
    return api('billing-status?slug='+encodeURIComponent(slug)).then(function(r){
      var bb=(r.status===200&&r.data.ok)?(r.data.billing||null):null;
      S.billing = (bb&&bb.status==='comped') ? bb : ((r.status===200&&r.data.ok&&r.data.configured) ? bb : null);
      render();
    });
  }

  /* ---------------- auth flows ---------------- */
  var CARDS=['noSalonCard','loginCard','welcomeCard','forgotCard','resetCard'];
  function showAuth(id){
    show($('auth'),true); show($('app'),false); show($('botnav'),false);
    CARDS.forEach(function(c){ show($(c), c===id); });
  }
  /* New online bookings show up without a reload: re-check every minute
     while the portal is on screen, and whenever it comes back into view.
     Never while someone is typing or has a pop-up open. */
  function startLiveRefresh(){
    if(S.liveTimer) return;
    var busy=function(){
      var a=document.activeElement;
      return $('scrim').classList.contains('open') || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
    };
    var tick=function(){
      if(document.visibilityState!=='visible' || busy()) return;
      if(['today','calendar','checkout','insights','payments'].indexOf(S.route)!==-1){ loadBookings(); if(me&&me.role==='admin') loadNoshow(); }
    };
    S.liveTimer=setInterval(tick,60000);
    document.addEventListener('visibilitychange',function(){ if(document.visibilityState==='visible') tick(); });
    window.addEventListener('focus',tick);
  }
  function showApp(){
    show($('auth'),false); show($('app'),true); show($('botnav'),true);
    $('avatar').textContent=initials(me.name); $('avatar').title=me.name;
    $('brandSub').textContent = me.role==='admin' ? 'Owner Portal' : 'Staff Portal';
    $('viewSiteBtn').onclick=function(){ window.open(S.salon.url,'_blank'); };
    if(!SCREENS[S.route] || !visible(S.route)) S.route='today';
    render();
    loadBookings(); loadCalExtra();
    startLiveRefresh();
    if(me.role==='admin'){ loadTakeover(qs.get('takeover')==='done'); }
    if(me.role==='admin'){ loadTeam(); loadPayments(); loadBilling(); loadExtra(); loadAvailability(); loadNoshow(); }
    else if(me.independent){ loadPayments(); }
    setupInstall();
  }

  function doLogin(){
    hideMsg('loginMsg');
    var btn=$('loginBtn'); btn.disabled=true;
    api('login','POST',{slug:slug,email:$('li-email').value.trim(),password:$('li-pass').value})
      .then(function(r){
        btn.disabled=false;
        if(r.data.ok){ me={slug:slug,email:$('li-email').value.trim().toLowerCase(),role:r.data.role,name:r.data.name}; showApp(); }
        else msg('loginMsg', r.data.error||'Sign-in failed.');
      });
  }
  function doWelcome(){
    hideMsg('welcomeMsg');
    var p1=$('wl-pass').value, p2=$('wl-pass2').value;
    if(p1.length<8) return msg('welcomeMsg','Password needs at least 8 characters.');
    if(p1!==p2) return msg('welcomeMsg',"Those passwords don't match.");
    var btn=$('welcomeBtn'); btn.disabled=true;
    api('set-password','POST',{slug:slug,email:$('wl-email').value.trim(),invite:inviteCode,password:p1})
      .then(function(r){
        btn.disabled=false;
        if(r.data.ok){ history.replaceState({},'','/p/'+slug);
          me={slug:slug,email:$('wl-email').value.trim().toLowerCase(),role:r.data.role,name:r.data.name}; showApp(); }
        else msg('welcomeMsg', r.data.error||'That link did not work.');
      });
  }
  function doForgot(){
    hideMsg('forgotMsg');
    var email=$('fg-email').value.trim();
    if(!email) return msg('forgotMsg','Enter your email first.');
    var btn=$('forgotBtn'); btn.disabled=true;
    api('forgot-password','POST',{slug:slug,email:email}).then(function(r){
      btn.disabled=false;
      if(r.status===0) return msg('forgotMsg', r.data.error);
      msg('forgotMsg',"If that email has an account here, a reset link is on its way. Check your inbox (and spam).",true);
    });
  }
  function doReset(){
    hideMsg('resetMsg');
    var p1=$('rs-pass').value, p2=$('rs-pass2').value;
    if(p1.length<8) return msg('resetMsg','Password needs at least 8 characters.');
    if(p1!==p2) return msg('resetMsg',"Those passwords don't match.");
    var btn=$('resetBtn'); btn.disabled=true;
    api('set-password','POST',{slug:slug,email:$('rs-email').value.trim(),invite:resetCode,password:p1})
      .then(function(r){
        btn.disabled=false;
        if(r.data.ok){ history.replaceState({},'','/p/'+slug);
          me={slug:slug,email:$('rs-email').value.trim().toLowerCase(),role:r.data.role,name:r.data.name}; showApp(); }
        else msg('resetMsg', r.data.error||'That link expired or was already used. Request a new one from the sign-in page.');
      });
  }

  $('loginBtn').addEventListener('click',doLogin);
  $('li-pass').addEventListener('keydown',function(e){ if(e.key==='Enter') doLogin(); });
  $('welcomeBtn').addEventListener('click',doWelcome);
  $('wl-pass2').addEventListener('keydown',function(e){ if(e.key==='Enter') doWelcome(); });
  $('forgotBtn').addEventListener('click',doForgot);
  $('resetBtn').addEventListener('click',doReset);
  $('rs-pass2').addEventListener('keydown',function(e){ if(e.key==='Enter') doReset(); });
  $('showForgot').addEventListener('click',function(e){ e.preventDefault(); showAuth('forgotCard'); });
  $('backToLogin').addEventListener('click',function(e){ e.preventDefault(); showAuth('loginCard'); });
  $('logoutBtn').addEventListener('click',function(){
    api('logout','POST').then(function(){ me=null; showAuth('loginCard'); });
  });

  /* ---------------- add to home screen ---------------- */
  var deferredInstall=null;
  window.addEventListener('beforeinstallprompt',function(e){ e.preventDefault(); deferredInstall=e; });
  function installDismissed(){ try{ return localStorage.getItem('sv-install-dismissed')==='1'; }catch(e){ return false; } }
  function isStandalone(){ return (window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches)||window.navigator.standalone===true; }
  function setupInstall(){
    if(isStandalone()||installDismissed()) return;
    var ua=navigator.userAgent||'';
    var isIOS=/iphone|ipad|ipod/i.test(ua)&&!window.MSStream;
    if(!isIOS && !deferredInstall) return;
    setTimeout(function(){
      var h='<h3>Put this on your home screen</h3><p class="msub">Then it opens like an app — one tap, full screen, always signed in.</p>';
      if(isIOS){
        h+='<div class="instw"><ol>'
         + '<li><span class="ic"><svg viewBox="0 0 24 24"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 11v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9"/></svg></span><span>Tap the <b>Share</b> button in Safari</span></li>'
         + '<li><span class="ic"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/></svg></span><span>Scroll down and tap <b>Add to Home Screen</b></span></li>'
         + '<li><span class="ic"><svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg></span><span>Tap <b>Add</b> — done</span></li>'
         + '</ol></div>';
      }
      h+='<div class="mact">'
       + (deferredInstall?'<button class="btn" onclick="androidInstall()">Install app</button>':'')
       + '<button class="btn ghost" onclick="dismissInstall()">Maybe later</button></div>';
      openModal(h);
    },1200);
  }
  window.androidInstall=function(){
    if(!deferredInstall) return closeModal();
    deferredInstall.prompt();
    deferredInstall.userChoice.then(function(){ deferredInstall=null; closeModal(); });
  };
  window.dismissInstall=function(){
    try{ localStorage.setItem('sv-install-dismissed','1'); }catch(e){}
    closeModal();
  };

  /* ---------------- start ---------------- */
  var billingReturn=qs.get('billing')||'';
  if(billingReturn && slug){ try{ history.replaceState({},'','/p/'+slug); }catch(e){} }

  if(!slug){ showAuth('noSalonCard'); }
  else{
    api('salon-config?slug='+encodeURIComponent(slug)).then(function(r){
      if(r.status===200&&r.data.ok) applySalon(r.data);
      if(view==='welcome'&&inviteCode){ $('wl-email').value=urlEmail; showAuth('welcomeCard'); }
      else if(view==='reset'&&resetCode){ $('rs-email').value=urlEmail; showAuth('resetCard'); }
      else if(view==='reset'){ showAuth('forgotCard'); }
      else{
        api('me').then(function(r2){
          if(r2.status===200&&r2.data.ok&&r2.data.slug===slug){ me=r2.data; showApp(); }
          else showAuth('loginCard');
        });
      }
      if(billingReturn==='success') setTimeout(function(){ toast('You’re all set — trial active','ok'); },600);
    });
    if('serviceWorker' in navigator){ navigator.serviceWorker.register('/sw.js').catch(function(){}); }
  }
})();
