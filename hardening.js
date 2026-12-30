'use strict';

// Stable GLB names are shared by the desktop and mobile meshes.
const hardeningParts={
  'SLU 6M | Body':'Корпус',
  'L | SLN 6M':'Гайка Л', 'R | SLN 6M':'Гайка П',
  'L | SLFF 6M':'Переднее Л', 'R | SLFF 6M':'Переднее П',
  'L | SLFB 6M':'Заднее Л', 'R | SLFB 6M':'Заднее П'
};
const hardeningRanges={
  start:[0,95,1],fade:[1,50,1],width:[.5,5,.1],strength:[0,2,.05],
  fresnel:[0,2,.05],power:[1,8,.1],thickness:[.02,.6,.01],opacity:[0,1,.01],
  speed:[0,1.5,.01],span:[.03,.5,.01],radius:[2,24,1],glow:[0,2,.05]
};
const hardeningModes={orbit:'По контуру',wave:'Вдоль оси',organic:'Органический'};
function readHardening(raw={}){
  const check=(ok,key)=>{if(!ok)throw Error('Некорректный параметр Surface Hardening «'+key+'».')};
  check(raw&&typeof raw==='object'&&!Array.isArray(raw),'настройки');
  const out={};
  for(const [key,[min,max]] of Object.entries(hardeningRanges)){
    if(!(key in raw))continue;
    const value=raw[key];
    check(Number.isFinite(value)&&value>=min&&value<=max,key);
    out[key]=value;
  }
  for(const key of ['enabled','bloom','reverse'])if(key in raw){
    check(typeof raw[key]==='boolean',key);
    out[key]=raw[key];
  }
  for(const key of ['base','middle','peak'])if(key in raw){
    check(typeof raw[key]==='string'&&/^#[a-f0-9]{6}$/i.test(raw[key]),key);
    out[key]=raw[key];
  }
  for(const [key,modes] of [['mode',Object.keys(hardeningModes)],['style',['contour','shell']]]){
    if(key in raw){
      check(modes.includes(raw[key]),key);
      out[key]=raw[key];
    }
  }
  if('parts' in raw){
    check(Array.isArray(raw.parts)&&raw.parts.every(name=>Object.keys(hardeningParts).includes(name)),'детали');
    out.parts=[...new Set(raw.parts)];
  }
  return out;
}

function createHardening(renderer,model,camera,invalidate){
  const rings=Object.keys(hardeningParts).filter(name=>name.includes('SLF'));
  const defaults={
    enabled:true,parts:rings,style:'contour',mode:'orbit',start:42,fade:18,
    width:1.6,strength:1,fresnel:.75,power:3.4,thickness:.15,opacity:.22,
    base:'#c51e10',middle:'#ff653b',peak:'#fff4da',speed:.21,span:.19,reverse:false,
    bloom:true,radius:10,glow:.7
  };
  const config={};
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const panel=document.getElementById('hardening');
  const sync=[];
  let progress=0,amount=0,dirty=true,previous=0;
  const size=new THREE.Vector2(),lastView=new THREE.Matrix4(),lastProjection=new THREE.Matrix4();
  const maskScene=new THREE.Scene();
  const mask=new THREE.WebGLRenderTarget(1,1,{minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});
  const light=new THREE.WebGLRenderTarget(1,1,{depthBuffer:false});
  const blur=new THREE.WebGLRenderTarget(1,1,{depthBuffer:false});
  // Cache the visible surface, including unselected occluders. Channels hold part ID,
  // grazing angle, axial coordinate and screen angle around each projected center.
  const surfaces=model.children.map((part,index)=>{
    const geometry=part.geometry;
    if(!geometry.boundingBox)geometry.computeBoundingBox();
    const box=geometry.boundingBox;
    const material=new THREE.ShaderMaterial({
      uniforms:{
        layer:{value:0},partId:{value:0},extent:{value:new THREE.Vector2(box.min.x,box.max.x)},
        resolution:{value:size}
      },
      vertexShader:`
        uniform float layer;
        uniform vec2 extent;
        varying vec3 vNormal, vEye;
        varying float vAxis;
        varying vec2 vCenter;
        void main(){
          vec4 eye=modelViewMatrix*vec4(position+normal*layer,1.);
          vec4 center=projectionMatrix*modelViewMatrix*vec4(0.,0.,0.,1.);
          vCenter=.5+.5*center.xy/max(.001,center.w);
          vEye=-eye.xyz;
          vNormal=normalMatrix*normal;
          vAxis=(position.x-extent.x)/(extent.y-extent.x);
          gl_Position=projectionMatrix*eye;
        }`,
      fragmentShader:`
        uniform vec2 resolution;
        uniform float partId;
        varying vec3 vNormal, vEye;
        varying float vAxis;
        varying vec2 vCenter;
        void main(){
          vec2 offset=gl_FragCoord.xy-vCenter*resolution;
          float angle=atan(offset.y,offset.x+.00001)*.159154943+.5;
          float rim=1.-clamp(dot(normalize(vNormal),normalize(vEye)),0.,1.);
          gl_FragColor=vec4(partId,rim,vAxis,angle);
        }`
    });
    const copy=new THREE.Mesh(geometry,material);
    copy.matrixAutoUpdate=false;
    maskScene.add(copy);
    return {part,copy,uniforms:material.uniforms,id:(index+1)/8};
  });

  const uniforms={
    surface:{value:mask.texture},emission:{value:light.texture},soft:{value:blur.texture},
    texel:{value:new THREE.Vector2()},phase:{value:0},alpha:{value:0},pattern:{value:0},
    base:{value:new THREE.Color()},middle:{value:new THREE.Color()},peak:{value:new THREE.Color()}
  };
  for(const key of ['width','power','fresnel','strength','opacity','span','radius','glow'])uniforms[key]={value:0};
  const plane=new THREE.PlaneGeometry(2,2);
  const screenCamera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  function pass(fragmentShader,overlay=false){
    const material=new THREE.ShaderMaterial({
      uniforms,depthTest:false,depthWrite:false,toneMapped:false,
      transparent:overlay,blending:overlay?THREE.AdditiveBlending:THREE.NoBlending,
      vertexShader:`
        varying vec2 coord;
        void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}`,
      fragmentShader:'varying vec2 coord;\n'+fragmentShader
    });
    const quad=new THREE.Mesh(plane,material);
    quad.frustumCulled=false;
    return quad;
  }
  const shade=`
    uniform sampler2D surface;
    uniform vec2 texel;
    uniform vec3 base,middle,peak;
    uniform float width,power,fresnel,opacity,phase,pattern,strength,span,alpha;
    float different(vec2 offset,float id){
      return step(.05,abs(texture2D(surface,coord+offset).r-id));
    }
    void main(){
      vec4 field=texture2D(surface,coord);
      if(field.r<.05){gl_FragColor=vec4(0.);return;}
      vec2 d=texel*width;
      vec2 diag=d*.7071;
      float hits=different(vec2(d.x,0.),field.r)+different(vec2(-d.x,0.),field.r)
                +different(vec2(0.,d.y),field.r)+different(vec2(0.,-d.y),field.r)
                +different(diag,field.r)+different(-diag,field.r)
                +different(vec2(diag.x,-diag.y),field.r)+different(vec2(-diag.x,diag.y),field.r);
      float edge=smoothstep(0.,3.2,hits);
      float axis=field.b;
      float angle=field.a;
      float path=pattern<.5?angle:.67*axis+.16;
      float dist=abs(fract(path-phase+.5)-.5);
      float pulse=exp(-3.5*dist*dist/(span*span));
      if(pattern>1.5){
        float drift=sin(6.283185*(angle+phase)+2.*axis)*.25+
                    sin(6.283185*(axis-phase)+sin(12.56637*angle))*.25+.5;
        pulse=smoothstep(.45-span,.98,drift);
      }
      vec3 tint=mix(base,middle,smoothstep(0.,.65,pulse));
      tint=mix(tint,peak,smoothstep(.6,1.,pulse));
      float layer=max(edge,max(fresnel*pow(field.g,power),opacity));
      vec3 light=tint*layer*(.62+1.05*pulse)*strength*alpha;
      gl_FragColor=vec4(light,1.);
    }`;
  const direct=pass(shade,true),source=pass(shade);
  const kernel=`
    uniform vec2 texel;
    uniform float radius;
    vec3 gaussian(sampler2D image,vec2 stepUV){
      vec3 sum=texture2D(image,coord).rgb*.227027;
      for(int i=1;i<=4;i++){
        float f=float(i);
        float w=.227027*exp(-.155*f*f);
        vec2 shift=stepUV*f;
        sum+=(texture2D(image,coord+shift).rgb+texture2D(image,coord-shift).rgb)*w;
      }
      return sum;
    }`;
  const horizontal=pass(kernel+`
    uniform sampler2D emission;
    void main(){gl_FragColor=vec4(gaussian(emission,vec2(texel.x*radius*.25,0.)),1.);}`);
  const composite=pass(kernel+`
    uniform sampler2D emission,soft;
    uniform float glow;
    void main(){
      vec3 halo=gaussian(soft,vec2(0.,texel.y*radius*.25));
      gl_FragColor=vec4(texture2D(emission,coord).rgb+glow*halo,1.);
    }`,true);

  function draw(){
    const now=performance.now();
    const moving=config.speed>0&&!motion.matches;
    if(moving){
      const dt=previous?Math.min(.08,(now-previous)/1000):0;
      uniforms.phase.value=(1+uniforms.phase.value+dt*config.speed*(config.reverse?-1:1))%1;
      invalidate();
    }
    previous=now;
    const {width,height}=renderer.domElement;
    if(!width||!height)return;
    // Limit offscreen memory on high-DPR tablets without lowering the model resolution.
    const scale=Math.min(1,Math.sqrt(2073600/(width*height)));
    const w=Math.round(width*scale),h=Math.round(height*scale);
    const ratio=renderer.getPixelRatio()*scale;
    uniforms.width.value=Math.max(.6,config.width*ratio);
    uniforms.radius.value=config.radius*ratio;
    uniforms.texel.value.set(1/w,1/h);
    if(w!==size.x||h!==size.y){
      mask.setSize(w,h);
      size.set(w,h);
      dirty=true;
    }
    const halo=config.bloom&&config.glow>0;
    const target=renderer.getRenderTarget(),autoClear=renderer.autoClear;
    const oldColor=renderer.getClearColor(new THREE.Color()),oldAlpha=renderer.getClearAlpha();
    try{
      renderer.autoClear=true;
      if(dirty||!lastView.equals(camera.matrixWorld)||!lastProjection.equals(camera.projectionMatrix)){
        for(const {part,copy} of surfaces){
          copy.matrix.copy(part.matrixWorld);
          copy.matrixWorldNeedsUpdate=true;
        }
        renderer.setRenderTarget(mask);
        renderer.setClearColor(0,0);
        renderer.render(maskScene,camera);
        lastView.copy(camera.matrixWorld);
        lastProjection.copy(camera.projectionMatrix);
        dirty=false;
      }
      if(halo){
        light.setSize(w,h);
        blur.setSize(Math.ceil(w/2),Math.ceil(h/2));
        renderer.setRenderTarget(light);
        renderer.render(source,screenCamera);
        renderer.setRenderTarget(blur);
        renderer.render(horizontal,screenCamera);
      }
      renderer.setRenderTarget(target);
      renderer.autoClear=false;
      renderer.render(halo?composite:direct,screenCamera);
    }finally{
      renderer.autoClear=autoClear;
      renderer.setRenderTarget(target);
      renderer.setClearColor(oldColor,oldAlpha);
    }
  }

  function element(parent,tag,text){
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    parent.append(node);
    return node;
  }
  function options(parent){
    const row=element(parent,'div');
    row.className='options';
    return row;
  }
  function toggle(parent,key,title){
    const label=element(parent,'label');
    const input=element(label,'input');
    input.type='checkbox';
    input.onchange=()=>{config[key]=input.checked;apply()};
    label.append(title);
    sync.push(()=>input.checked=config[key]);
  }
  function select(key,label,choices){
    const row=element(panel,'label',label);
    row.className='bar';
    const input=element(row,'select');
    for(const [value,title] of Object.entries(choices))element(input,'option',title).value=value;
    input.onchange=()=>{config[key]=input.value;apply()};
    sync.push(()=>input.value=config[key]);
  }
  function range(parent,key,label){
    const row=element(parent,'label',label);
    row.className='param';
    const input=element(row,'input'),out=element(row,'output');
    const [min,max,step]=hardeningRanges[key];
    Object.assign(input,{type:'range',min,max,step});
    input.oninput=()=>{config[key]=input.valueAsNumber;out.value=input.value;apply()};
    sync.push(()=>input.value=out.value=config[key]);
  }
  let status,shell,palette,glow;
  if(panel){
    const main=options(panel);
    toggle(main,'enabled','Включить');
    toggle(main,'bloom','Ореол');
    status=element(panel,'p');
    status.className='hardening-note';
    const actions=element(panel,'div');
    actions.className='bar';
    for(const [name,parts] of [['Все',Object.keys(hardeningParts)],['Кольца',rings],['Снять выбор',[]]]){
      element(actions,'button',name).onclick=()=>{config.parts=[...parts];refresh()};
    }
    const checks=options(panel);
    for(const [name,title] of Object.entries(hardeningParts)){
      const label=element(checks,'label');
      label.title=name;
      const input=element(label,'input');
      input.type='checkbox';
      input.onchange=()=>{
        config.parts=config.parts.filter(k=>k!==name);
        if(input.checked)config.parts.push(name);
        apply();
      };
      label.append(title);
      sync.push(()=>input.checked=config.parts.includes(name));
    }
    select('style','Слой',{contour:'Контур + Fresnel',shell:'Оболочка + контур'});
    range(panel,'width','Контур, px');
    range(panel,'strength','Яркость');
    range(panel,'fresnel','Fresnel');
    range(panel,'power','Степень Fresnel');
    shell=element(panel,'div');
    range(shell,'thickness','Смещение, мм');
    range(shell,'opacity','Плотность слоя');
    select('mode','Перелив',hardeningModes);
    palette=element(panel,'div');
    palette.className='hardening-palette';
    for(const [key,title] of [['base','Основа'],['middle','Переход'],['peak','Блик']]){
      const label=element(palette,'label',title);
      const input=element(label,'input');
      input.type='color';
      input.oninput=()=>{config[key]=input.value;apply()};
      sync.push(()=>input.value=config[key]);
    }
    range(panel,'speed','Скорость');
    range(panel,'span','Ширина блика');
    toggle(options(panel),'reverse','Обратное направление');
    glow=element(panel,'div');
    range(glow,'glow','Сила ореола');
    range(glow,'radius','Радиус, px');
    element(panel,'p','По ходу разборки').className='hardening-note';
    range(panel,'start','Начало, %');
    range(panel,'fade','Нарастание, %');
    element(panel,'button','Сбросить эффект').onclick=()=>reset();

  }
  function updateAmount(){
    const start=config.start,end=Math.min(100,start+config.fade);
    amount=config.enabled&&config.parts.length?THREE.MathUtils.smoothstep(progress,start,end):0;
    uniforms.alpha.value=amount;
    if(status)status.textContent=!config.enabled?'Эффект выключен':!config.parts.length?'Выберите детали':
      amount===0?'Передвиньте ползунок разборки дальше '+start+' %':
      'Разборка '+Math.round(progress)+' % · слой '+Math.round(amount*100)+' %'+
      (motion.matches?' · движение отключено системой':'');
    if(!amount)previous=0;
  }
  function apply(){
    if(shell)shell.hidden=config.style!=='shell';
    if(glow)glow.hidden=!config.bloom;
    for(const key of ['power','fresnel','strength','span','glow'])uniforms[key].value=config[key];
    uniforms.opacity.value=config.style==='shell'?config.opacity:0;
    uniforms.pattern.value=Object.keys(hardeningModes).indexOf(config.mode);
    for(const key of ['base','middle','peak']){
      uniforms[key].value.setHex(parseInt(config[key].slice(1),16),THREE.LinearSRGBColorSpace);
    }
    if(palette)palette.style.backgroundImage='linear-gradient(90deg,'+[config.base,config.middle,config.peak].join(',')+')';
    for(const {part,uniforms:u,id} of surfaces){
      const selected=config.parts.includes(part.name);
      const layer=selected&&config.style==='shell'?config.thickness:0;
      const partId=selected?id:0;
      if(u.layer.value!==layer||u.partId.value!==partId)dirty=true;
      u.layer.value=layer;
      u.partId.value=partId;
    }
    updateAmount();
    invalidate();
  }
  function refresh(){sync.forEach(fn=>fn());apply()}
  function reset(values={}){
    Object.assign(config,structuredClone({...defaults,...values}));
    previous=0;
    uniforms.phase.value=0;
    refresh();
  }
  motion.addEventListener('change',invalidate);
  reset();
  return {
    config,reset,
    get active(){return amount>0&&config.strength>0},
    get bytes(){return mask.width*mask.height*8+4*(light.width*light.height+blur.width*blur.height)},
    geometryChanged(){dirty=true},
    pose(fraction){
      progress=100*fraction;
      dirty=true;
      updateAmount();
    },
    render(skip,fade=1){
      uniforms.alpha.value=amount*fade;
      if(this.active&&!skip&&model.visible&&fade>0)draw();
      else previous=0;
    }
  };
}
