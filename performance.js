'use strict';

// Track actual submitted passes. The renderer otherwise resets its counters on each render().
function createPerformancePanel({renderer,scene,model,photo,pressure,hardening,lod,requestRender,resize}){
  const id=name=>document.getElementById(name);
  const panel=id('performancePanel'),auto=id('autoQuality'),target=id('targetRate');
  const button=id('benchmark'),progress=id('testProgress'),status=id('testStatus');
  const meter=panel.querySelector('.meter i'),canvas=renderer.domElement;
  const lines=scene.getObjectByName('Pressure Lines');
  const gl=renderer.getContext();
  const ext=renderer.capabilities.isWebGL2&&gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const samples=gl.getParameter(gl.SAMPLES)||1;
  renderer.info.autoReset=false;
  const queue=[];
  let active=null,live=series(),last=0,lastPaint=0,idleTimer,job=null;
  let level=0,slow=0,fast=0,settle=0;
  const scales=[1,.85,.7,.55,.55];
  const ms=v=>v==null?'—':v.toFixed(2)+' мс';
  const budget=()=>1000/Number(target.value);
  const average=a=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
  function percentile(a,f=.5){
    if(!a.length)return null;
    return [...a].sort((a,b)=>a-b)[Math.floor((a.length-1)*f)];
  }
  function series(){return {frame:[],cpu:[],gpu:[]}}
  function rows(node,values){
    node.replaceChildren();
    for(const [label,value] of values){
      const dt=document.createElement('dt'),dd=document.createElement('dd');
      dt.textContent=label;
      dd.textContent=value;
      node.append(dt,dd);
    }
  }

  // Never wait on the GPU. Samples belong to the pass that submitted them.
  function poll(){
    if(!ext||!queue.length)return;
    const disjoint=gl.getParameter(ext.GPU_DISJOINT_EXT);
    while(queue.length){
      const {query,dest}=queue[0];
      if(!disjoint&&!gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE))break;
      if(!disjoint){
        const t=gl.getQueryParameter(query,gl.QUERY_RESULT)/1e6;
        if(t>0&&Number.isFinite(t))dest.gpu.push(t);
      }
      gl.deleteQuery(query);
      queue.shift();
    }
  }
  function startQuery(dest){
    if(!ext||!dest||queue.length>=8||gl.isContextLost())return;
    const query=gl.createQuery();
    if(!query)return;
    gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
    active={query,dest};
  }
  function endQuery(){
    if(!active)return;
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    queue.push(active);
    active=null;
  }
  const buffers=new Set();
  function trackGeometry(geometry){
    for(const attr of [...Object.values(geometry.attributes),geometry.index]){
      if(attr)buffers.add(attr.array);
    }
  }
  model.children.forEach(part=>trackGeometry(part.geometry));
  function memory(){
    const pixels=canvas.width*canvas.height;
    const env=scene.environment?.image;
    const hdr=env?env.width*env.height*8:0;
    const geometry=[...buffers].reduce((n,a)=>n+a.byteLength,0);
    // RGBA + depth, MSAA resolve, GTAO targets, the shared machining map and PMREM.
    return (geometry+pixels*(samples*8+(samples>1?4:0))+photo.depthBytes+hardening.bytes+
      512*512*4*4/3+hdr)/1048576;
  }
  function qualityLabel(){
    const ratio=renderer.getPixelRatio().toFixed(2);
    id('qualityState').textContent=lod+' · DPR '+ratio+' · '+Math.round(scale()*100)+' %'+
      (level===4&&photo.config.gtao?' · GTAO приостановлен':'');
  }
  function paint(data){
    const interval=average(data.frame),gpu=percentile(data.gpu),cpu=percentile(data.cpu);
    const info=renderer.info.render;
    id('fps').textContent=interval?Math.round(1000/interval)+' FPS':'Пауза';
    qualityLabel();
    const load=(interval??Math.max(cpu||0,gpu||0))/budget();
    meter.style.width=Math.min(100,load*100)+'%';
    meter.classList.toggle('over',load>1.08);
    rows(id('frameStats'),[
      ['Кадр / бюджет',ms(interval)+' / '+ms(budget())],
      ['Кадр p95',ms(percentile(data.frame,.95))],
      ['CPU · медиана',ms(cpu)],['GPU · медиана',ext?ms(gpu):'нет таймера'],
      ['Буфер',canvas.width+' × '+canvas.height],
      ['Треугольники',info.triangles.toLocaleString('ru-RU')],
      ['Draw calls',info.calls],['Видеопамять','≈ '+Math.round(memory())+' МиБ']
    ]);
  }
  function scale(){return job?.stage.key==='pixels' ? .7*job.initialScale : scales[level]}
  function quality(next){
    const changed=scales[level]!==scales[next];
    level=next;
    slow=fast=0;
    settle=performance.now()+1200;
    if(changed)resize();
    requestRender();
  }
  function adapt(data,now){
    if(!auto.checked||now<settle||data.frame.length<5||document.hidden)return;
    const interval=average(data.frame),gpu=percentile(data.gpu);
    const limit=budget();
    // Require sustained pressure. A display refresh cap alone is not evidence of GPU load.
    const overloaded=gpu!=null?gpu>limit*.96:interval>limit*1.14&&Number(target.value)<=60;
    const spare=gpu!=null?gpu<limit*.58&&interval<limit*1.08:interval<limit*.8;
    slow=overloaded?slow+1:0;
    fast=spare?fast+1:0;
    const max=photo.config.gtao&&!photo.comparing?4:3;
    if(slow>=2&&level<max)quality(level+1);
    else if(fast>=6&&level>0)quality(level-1);
  }

  function start(){
    const list=[['base','Вся сцена']];
    if(hardening.active)list.push(['hardening','Без упрочнения']);
    if(pressure.config.enabled)list.push(['lines','Без Pressure Lines']);
    if(!photo.comparing){
      if(photo.config.gtao&&photo.config.occlusion&&level!==4)list.push(['gtao','Без GTAO']);
      if(photo.config.pbr&&photo.config.hdr)list.push(['hdr','Без HDR-отражений']);
      if(photo.config.pbr)list.push(['pbr','Вместо PBR — сталь']);
      if(photo.config.texture)list.push(['texture','Без микрофактуры']);
    }
    list.push(['model','Без муфты'],['pixels','70 % разрешения']);
    const stages=list.map(([key,label])=>({key,label,...series(),count:0}));
    job={stages,stage:stages[0],index:0,pixels:canvas.width*canvas.height,initialScale:scales[level]};
    id('testResults').hidden=true;
    progress.hidden=false;
    progress.value=0;
    button.textContent='Остановить тест';
    button.setAttribute('aria-pressed','true');
    auto.disabled=target.disabled=true;
    requestRender();
  }
  function finish(message){
    if(!job)return;
    const completed=job;
    job=null;
    model.visible=true;
    lines.visible=pressure.config.enabled;
    photo.setPass(level===4?'gtao':'');
    progress.hidden=true;
    button.textContent='Запустить тест';
    button.setAttribute('aria-pressed','false');
    auto.disabled=target.disabled=false;
    live=series();
    last=0;
    settle=performance.now()+1500;
    resize();
    if(message)status.textContent=message;
    else report(completed);
  }
  function report({stages,pixels}){
    const base=stages[0],low=stages.at(-1);
    const timed=stages.every(s=>s.gpu.length>=5);
    const value=s=>timed?percentile(s.gpu):average(s.frame);
    const reference=value(base);
    status.textContent='Тест завершён · '+Math.round(1000/average(base.frame))+' FPS · '+pixels.toLocaleString('ru-RU')+' пикс.';
    const costs=[['Сцена · '+(timed?'GPU':'кадр'),ms(reference)]];
    for(const stage of stages.slice(1)){
      const delta=reference-value(stage);
      costs.push([stage.label,Math.abs(delta)<.1?'≈ 0 мс':(delta>0?'−':'+')+ms(Math.abs(delta))]);
    }
    rows(id('costs'),costs);
    id('costNote').textContent=(timed?'Медиана GPU. ':'Средний интервал кадров, зависит от VSync. ')+
      'Минус означает экономию. Разницы измерены отдельно и не суммируются. Камера неподвижна.';
    const profiles=[];
    const fit=timed&&value(low)<=reference*1.05;
    if(fit){
      // Two-point fit: fixed work plus a term proportional to rendered pixels.
      const fixed=Math.max(0,Math.min(reference,(value(low)-.49*reference)/.51));
      for(const [label,px,fps] of [['Телефон · 720p / 30',1280*720,30],['Телефон · 1080p / 60',1920*1080,60],
        ['Ноутбук · 1440p / 60',2560*1440,60],['ПК · 1440p / 120',2560*1440,120],['ПК · 4K / 60',3840*2160,60]]){
        const required=(fixed+(reference-fixed)*px/pixels)*fps/1000;
        profiles.push([label,required<.01?'< 0.01×':required.toFixed(2)+'×']);
      }
    }
    rows(id('profiles'),profiles);
    id('profileNote').textContent=fit?
      '1× — текущий GPU. Оценка по двум разрешениям при том же LOD и ракурсе. Не учитывает CPU, нагрев и различия архитектур.':
      timed?'Замеры нестабильны. Повторите тест после прогрева сцены.':
      'Недостаточно замеров GPU для прогноза. Интервал кадров не заменяет GPU-таймер.';
    id('testResults').hidden=false;
  }
  const warmup=8,measured=32;
  function step(now){
    const s=job.stage;
    if(s.count===0)status.textContent=(job.index+1)+' / '+job.stages.length+' · '+s.label;
    if(s.count>warmup&&s.count<=warmup+measured)s.frame.push(now-s.last);
    s.last=now;
    s.count++;
    progress.value=(job.index+Math.min(1,s.count/(warmup+measured+1)))/job.stages.length;
    if(s.count<=warmup+measured)return;
    if(job.index+1===job.stages.length){
      if(queue.some(q=>q.dest===s)&&s.count<warmup+measured+10)return;
      finish();
      return;
    }
    job.stage=job.stages[++job.index];
    if(job.stage.key==='pixels')resize();
  }
  function cancel(){
    if(job)finish('Тест остановлен. Настройки восстановлены.');
  }
  button.onclick=()=>job?cancel():start();
  auto.onchange=target.onchange=()=>quality(0);
  panel.addEventListener('toggle',()=>{
    if(!panel.open){
      cancel();
      if(!auto.checked){
        clearTimeout(idleTimer);
        id('fps').textContent='—';
      }
    }
    else {lastPaint=performance.now();last=0;live=series();requestRender()}
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)cancel();
    last=0;
    live=series();
  });
  for(const name of ['pointerdown','wheel','input','keydown','click']){
    document.addEventListener(name,event=>{
      if(!job||button.contains(event.target)||event.target===panel.querySelector('summary'))return;
      if(name==='wheel'&&event.target!==canvas)return;
      cancel();
    },true);
  }
  window.addEventListener('resize',cancel);
  let startTime,dest,monitoring;
  return {
    scale,
    get skipHardening(){return job?.stage.key==='hardening'},
    cancel,
    reset(){
      cancel();
      auto.checked=false;
      target.value='60';
      quality(0);
      id('testResults').hidden=true;
      status.textContent='Тест временно отключает отдельные эффекты. Не меняйте сцену до завершения.';
    },
    begin(){
      renderer.info.reset();
      const stage=job?.stage;
      const key=stage?.key;
      if(job){
        model.visible=key!=='model';
        lines.visible=pressure.config.enabled&&key!=='lines';
      }
      photo.setPass(level===4||key==='model'?'gtao':key||'');
      monitoring=panel.open||auto.checked||!!job;
      if(!monitoring){
        if(queue.length)poll();
        return;
      }
      poll();
      startTime=performance.now();
      if(stage){
        dest=stage.count>=warmup&&stage.count<warmup+measured?stage:null;
      }else{
        if(last&&startTime-last<500)live.frame.push(startTime-last);
        last=startTime;
        dest=live;
      }
      startQuery(dest);
    },
    end(){
      endQuery();
      if(!monitoring)return;
      const now=performance.now();
      if(dest)dest.cpu.push(now-startTime);
      if(lines.visible)trackGeometry(lines.geometry);
      clearTimeout(idleTimer);
      if(job){
        if(job.stage.count===warmup+measured)paint(job.stage);
        step(startTime);
        requestRender();
        return;
      }
      if(now-lastPaint>=600&&live.frame.length){
        paint(live);
        adapt(live,now);
        live=series();
        lastPaint=now;
      }
      idleTimer=setTimeout(()=>{
        poll();
        live.frame.length=0;
        paint(live);
        last=0;
        live=series();
      },650);
    }
  };
}
