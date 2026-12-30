// Line shaders from pressure-lines/main.js, isolated from the editor and its camera.
function createPressureLines(renderer, scene, invalidate, camera, controls, setBackground) {
const SEGMENTS=180, MAX_POINTS=8, MAX_LINES=300, MAX_DOTS=400000, ARC_SAMPLES=128;
const deformChunk = /* glsl */ `

#define MAX_POINTS ${MAX_POINTS}

uniform float uDensity;
uniform float uWidth;
uniform float uHeight;

uniform float uCompression;
uniform float uFocusWidth;
uniform float uFalloff;

uniform float uDepth;
uniform float uDepthFalloff;

uniform float uTurbulence;
uniform float uTurbulenceScale;

uniform float uWave;
uniform float uWaveFrequency;

uniform float uTime;

// x, y, width scale, strength
uniform vec4 uPoints[MAX_POINTS];
uniform int uPointCount;
uniform vec4 uCursor;


uniform vec2 uResolution;   // drawing buffer, device px
uniform float uPixelRatio;

varying float vPressure;
varying float vFade;


// ------------------------------------------------------------
// NOISE
// ------------------------------------------------------------

float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);

    return mix(
        mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
        mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
        f.y
    );
}


// ------------------------------------------------------------
// PRESSURE FIELD
// ------------------------------------------------------------

float pressureField(float dx, float focusWidth) {
    return exp(-pow(abs(dx / max(focusWidth, 0.001)), uFalloff));
}


// Накопление одной точки давления.
// keep — произведение (1 - p): даёт «мягкое объединение» зон, P <= 1.
void accumulate(
    vec4 pt, float x, float baseY,
    inout float keep, inout float weight, inout float targetY, inout float zSum
) {
    float p = pressureField(x - pt.x, uFocusWidth * pt.z) * pt.w;

    keep *= 1.0 - p;
    weight += p;
    targetY += p * pt.y;

    float dy = min(abs(baseY - pt.y) / (uHeight * 0.5), 1.0);
    zSum += p * (1.0 - pow(dy, uDepthFalloff));
}


// ------------------------------------------------------------
// DEFORM
// ------------------------------------------------------------

vec3 deform(float t, float lineId, out float pressure) {

    float x = (t - 0.5) * uWidth;

    float lineNormalized = lineId / max(uDensity - 1.0, 1.0);
    float baseY = (lineNormalized - 0.5) * uHeight;

    float keep = 1.0;
    float weight = 0.0;
    float targetY = 0.0;
    float zSum = 0.0;

    for (int i = 0; i < MAX_POINTS; i++) {
        if (i >= uPointCount) break;
        accumulate(uPoints[i], x, baseY, keep, weight, targetY, zSum);
    }



    accumulate(uCursor, x, baseY, keep, weight, targetY, zSum);
    pressure = 1.0 - keep;


    // COMPRESSION — линии стягиваются к центрам зон давления

    targetY = weight > 1e-4 ? targetY / weight : baseY;

    float y = mix(baseY, targetY, uCompression * pressure);


    // TURBULENCE — микронеровность металла, медленно «живёт»

    float n = noise(vec2(
        x * uTurbulenceScale,
        lineId * 0.37 + uTime * 0.6
    )) - 0.5;

    y += n * uTurbulence * (0.25 + pressure * 1.5);


    // ORGANIC WAVE

    y += sin(x * uWaveFrequency + lineId * 0.13 + uTime) * uWave * pressure;


    // DEPTH

    float z = min(zSum, 1.0) * uDepth;

    z += sin(x * 2.0 + lineId * 0.07 + uTime * 0.7) * pressure * 0.04;

    return vec3(x, y, z);
}


vec2 toScreen(vec4 clip) {
    return clip.xy / max(clip.w, 0.001) * uResolution * 0.5;
}


// Затухание к краям поля — по номеру линии и позиции вдоль неё
float edgeFade(float t, float lineId) {

    float normalizedY = abs(lineId / max(uDensity - 1.0, 1.0) - 0.5) * 2.0;
    float normalizedX = abs(t - 0.5) * 2.0;

    return
        (1.0 - smoothstep(0.65, 1.0, normalizedY)) *
        (1.0 - smoothstep(0.8, 1.0, normalizedX));
}
`;
const lineVertexShader = deformChunk + /* glsl */ `

uniform float uLineWidth;   // CSS px
uniform float uThinning;

attribute float aT;
attribute float aSide;
attribute float aLine;

varying float vSide;
varying float vHalfWidth;

void main() {

    float dt = 1.0 / float(${SEGMENTS - 1});

    float pressure;
    float unused;

    vec3 current = deform(aT, aLine, pressure);
    vec3 prev = deform(max(aT - dt, 0.0), aLine, unused);
    vec3 next = deform(min(aT + dt, 1.0), aLine, unused);

    mat4 mvp = projectionMatrix * modelViewMatrix;

    vec4 clip = mvp * vec4(current, 1.0);
    vec4 clipPrev = mvp * vec4(prev, 1.0);
    vec4 clipNext = mvp * vec4(next, 1.0);


    // Толщина в пикселях не зависит от перспективы,
    // как у «чертёжной» линии.

    vec2 dir = toScreen(clipNext) - toScreen(clipPrev);
    dir = length(dir) > 1e-5 ? normalize(dir) : vec2(1.0, 0.0);

    vec2 normal = vec2(-dir.y, dir.x);

    float halfWidth =
        0.5 * uLineWidth * uPixelRatio *
        mix(1.0, 1.0 - uThinning, pressure);

    // +1px запаса под сглаживание; тоньше 0.5px — уходим в прозрачность
    float extrude = max(halfWidth, 0.5) + 1.0;

    clip.xy += normal * aSide * extrude / (uResolution * 0.5) * clip.w;

    gl_Position = clip;

    vPressure = pressure;
    vFade = edgeFade(aT, aLine) * smoothstep(1.0, 8.0, clip.w);
    vSide = aSide * extrude;
    vHalfWidth = halfWidth;
}
`;
const shadeChunk = /* glsl */ `

uniform vec3 uColor;
uniform vec3 uGlowColor;

uniform float uOpacity;
uniform float uBrightness;
uniform float uCenterGlow;

varying float vPressure;
varying float vFade;

// Локальное свечение: цвет смещается к glow только в зоне давления
vec4 shade(float coverage) {

    float glow = pow(vPressure, 1.5);

    vec3 color = mix(
        uColor,
        uGlowColor,
        clamp(glow * uCenterGlow, 0.0, 1.0)
    );

    color *= (0.75 + glow * uCenterGlow * 0.5) * uBrightness;

    float alpha =
        uOpacity *
        vFade *
        coverage *
        (0.45 + glow * 0.55);

    return vec4(color, alpha);
}
`;
const lineFragmentShader = shadeChunk + /* glsl */ `

varying float vSide;
varying float vHalfWidth;

void main() {

    // Аналитическое покрытие пикселя поперёк линии

    float w = max(vHalfWidth, 0.5);

    float coverage =
        clamp(w + 0.5 - abs(vSide), 0.0, 1.0) *
        min(vHalfWidth * 2.0, 1.0);

    if (coverage <= 0.0) discard;

    gl_FragColor = shade(coverage);
}
`;

  // A single indexed ribbon mesh. Density changes only its draw range.
  const count=MAX_LINES*SEGMENTS*2;
  const t=new Float32Array(count),side=new Float32Array(count),line=new Float32Array(count);
  const indices=new Uint32Array(MAX_LINES*(SEGMENTS-1)*6);
  let index=0;
  for(let row=0;row<MAX_LINES;row++){
    for(let j=0;j<SEGMENTS;j++){
      const i=(row*SEGMENTS+j)*2;
      t[i]=t[i+1]=j/(SEGMENTS-1);
      side[i]=-1;side[i+1]=1;
      line[i]=line[i+1]=row;
      if(j===SEGMENTS-1)continue;
      indices.set([i,i+2,i+1,i+1,i+2,i+3],index);
      index+=6;
    }
  }
  const geometry=new THREE.BufferGeometry();
  for(const [name,data] of Object.entries({aT:t,aSide:side,aLine:line})){
    geometry.setAttribute(name,new THREE.BufferAttribute(data,1));
  }
  geometry.setIndex(new THREE.BufferAttribute(indices,1));
const dotVertexShader = deformChunk + /* glsl */ `

uniform float uDotSize;     // диаметр, CSS px
uniform float uDotGrowth;

// position.xy — угол квадрата (-1..1)
attribute float iT;
attribute float iLine;

varying vec2 vCorner;
varying float vRadius;

void main() {

    float pressure;

    vec3 current = deform(iT, iLine, pressure);

    vec4 clip = projectionMatrix * modelViewMatrix * vec4(current, 1.0);


    // Halftone: под давлением точки крупнее

    float radius =
        0.5 * uDotSize * uPixelRatio *
        (1.0 + uDotGrowth * pressure);

    float extent = max(radius, 0.5) + 1.0;

    clip.xy += position.xy * extent / (uResolution * 0.5) * clip.w;

    gl_Position = clip;

    vPressure = pressure;
    vFade = edgeFade(iT, iLine);
    vCorner = position.xy * extent;
    vRadius = radius;
}
`;


const dotFragmentShader = shadeChunk + /* glsl */ `

varying vec2 vCorner;
varying float vRadius;

void main() {

    // Аналитическое покрытие круга; точки меньше 1px уходят в прозрачность

    float r = max(vRadius, 0.5);

    float coverage =
        clamp(r + 0.5 - length(vCorner), 0.0, 1.0) *
        min(vRadius * 2.0, 1.0);

    if (coverage <= 0.0) discard;

    gl_FragColor = shade(coverage);
}
`;


const SCHEMES = {
    "Сталь": {
        background: "#1A1A1A", lineColor: "#5C7480", glowColor: "#A8CFD6", additive: false
    },
    "Петроль": {
        background: "#003B4A", lineColor: "#1B7A8C", glowColor: "#A8CFD6", additive: false
    },
    "Акцент Warm Red": {
        background: "#1A1A1A", lineColor: "#7A7A7A", glowColor: "#FF3B30", additive: false
    },
    "Светлая": {
        background: "#F2F2F2", lineColor: "#7A7A7A", glowColor: "#003B4A", additive: false
    }
};

const BUILTIN_PRESETS = {

    "Одна точка": {
        config: {},
        points: [{ x: 0, y: 0, width: 1, strength: 1 }]
    },

    "Широкая зона": {
        config: { focusWidth: 4.5, falloff: 4.5, compression: 0.7, depth: 1.4 },
        points: [{ x: 0, y: 0, width: 1, strength: 1 }]
    },

    "Две феррулы": {
        config: { focusWidth: 1.6, compression: 0.88, depth: 2.4 },
        points: [
            { x: -2.4, y: 0, width: 1, strength: 1 },
            { x: 2.4, y: 0, width: 0.8, strength: 0.9 }
        ]
    },

    "Ритм": {
        config: { focusWidth: 0.9, falloff: 2.4, compression: 0.9, depth: 1.2, density: 140 },
        points: [
            { x: -6, y: 0, width: 1, strength: 1 },
            { x: -2, y: 0, width: 1, strength: 1 },
            { x: 2, y: 0, width: 1, strength: 1 },
            { x: 6, y: 0, width: 1, strength: 1 }
        ]
    },

    "Точки — halftone": {
        config: { mode: "Dots", density: 70, dotSpacing: 1, dotSize: 2.2, dotGrowth: 2, compression: 0.75 },
        points: [{ x: 0, y: 0, width: 1, strength: 1 }]
    },

    "Акцент Warm Red": {
        config: { ...SCHEMES["Акцент Warm Red"], scheme: "Акцент Warm Red", centerGlow: 1.2 },
        points: [{ x: 1.5, y: 0.6, width: 1, strength: 1 }]
    }
};

const editorDefaults = {

    // FIELD
    density: 110,
    width: 18,
    height: 10,

    // PRESSURE
    compression: 0.82,
    focusWidth: 2.2,
    falloff: 2.0,

    // 3D
    depth: 2.0,
    depthFalloff: 1.5,

    // SURFACE
    turbulence: 0.06,
    turbulenceScale: 1.6,
    wave: 0.08,
    waveFrequency: 1.4,

    // STRUCTURE
    mode: "Lines",          // "Lines" | "Dots"
    opacity: 0.85,

    // LINES
    lineWidth: 1.2,         // CSS px
    thinning: 0.45,         // насколько линии истончаются в зоне давления

    // DOTS
    dotSpacing: 1.0,        // шаг вдоль линии, × расстояние между линиями
    dotSize: 2.0,           // диаметр, CSS px
    dotGrowth: 1.5,         // рост точек в зоне давления (halftone)

    // COLOR
    scheme: "Сталь",
    background: "#1A1A1A",
    lineColor: "#5C7480",
    glowColor: "#A8CFD6",
    brightness: 1.0,
    centerGlow: 1.0,
    additive: false,

    // ANIMATION
    animation: true,
    speed: 0.18,

    // INTERACTION
    cursorPressure: 0.0,
    showHandles: true
};

  const defaults={
    ...editorDefaults,enabled:true,animation:!matchMedia('(prefers-reduced-motion: reduce)').matches,
    x:1,y:-28,z:.5,scale:4,width:26,height:16.14,density:90,
    compression:.49,focusWidth:4.25,falloff:1.94,depth:6,depthFalloff:4,
    turbulence:.033,turbulenceScale:.2,wave:.324,waveFrequency:.88,
    opacity:1,lineWidth:1,thinning:.62,speed:.32,dotSize:2,dotGrowth:1.5,
    color:'#c2c2c2',glowColor:'#383838',showHandles:false,scheme:'Своя',
    points:[{x:-2.24,y:-1.49,width:.7,strength:.89},{x:3,y:1.25,width:1,strength:.89}]
  };
  // The scene owns the background. Keep the existing Playground key for line color.
  delete defaults.background;
  delete defaults.lineColor;
  const config={};
  const vectors=Array.from({length:MAX_POINTS},()=>new THREE.Vector4());
  const cursor=new THREE.Vector4(0,0,1,0);
  const uniforms={
    uPoints:{value:vectors},uPointCount:{value:0},uCursor:{value:cursor},uTime:{value:0},
    uResolution:{value:new THREE.Vector2()},uPixelRatio:{value:1},
    uColor:{value:new THREE.Color()},uGlowColor:{value:new THREE.Color()}
  };
  const shaderKeys=['density','width','height','compression','focusWidth','falloff','depth',
    'depthFalloff','turbulence','turbulenceScale','wave','waveFrequency','lineWidth','thinning',
    'dotSize','dotGrowth','opacity','brightness','centerGlow'];
  const scalar={};
  for(const key of shaderKeys){
    scalar[key]=uniforms['u'+key[0].toUpperCase()+key.slice(1)]={value:0};
  }
  function shader(vertexShader,fragmentShader){
    const material=new THREE.ShaderMaterial({uniforms,vertexShader,fragmentShader,
      transparent:true,side:THREE.DoubleSide,depthWrite:false,depthTest:true,toneMapped:false});
    material.forceSinglePass=true;
    return material;
  }
  const material=shader(lineVertexShader,lineFragmentShader);
  const mesh=new THREE.Mesh(geometry,material);
  mesh.name='Pressure Lines';
  mesh.frustumCulled=false;
  scene.add(mesh);
  const dotMaterial=shader(dotVertexShader,dotFragmentShader);
const dotGeometry = new THREE.InstancedBufferGeometry();

dotGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
    -1, -1, 0,
     1, -1, 0,
     1,  1, 0,
    -1,  1, 0
]), 3));

dotGeometry.setIndex([0, 1, 2, 0, 2, 3]);

const dotT = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DOTS), 1);
const dotLine = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DOTS), 1);

dotT.setUsage(THREE.DynamicDrawUsage);
dotLine.setUsage(THREE.DynamicDrawUsage);

dotGeometry.setAttribute("iT", dotT);
dotGeometry.setAttribute("iLine", dotLine);
dotGeometry.instanceCount = 0;

const arcX = new Float32Array(ARC_SAMPLES);
const arcY = new Float32Array(ARC_SAMPLES);
const arcZ = new Float32Array(ARC_SAMPLES);
const arcLength = new Float32Array(ARC_SAMPLES);

function samplePressure(source, x, baseY, acc) {

    const [px, py, widthScale, strength] = source;

    const focus = Math.max(config.focusWidth * widthScale, 0.001);
    const p = Math.exp(-Math.pow(Math.abs((x - px) / focus), config.falloff)) * strength;

    acc.keep *= 1 - p;
    acc.weight += p;
    acc.targetY += p * py;

    const dy = Math.min(Math.abs(baseY - py) / (config.height * 0.5), 1);
    acc.zSum += p * (1 - Math.pow(dy, config.depthFalloff));
}

function buildArcTable(lineId, sources, time) {

    const lineNormalized = lineId / Math.max(config.density - 1, 1);
    const baseY = (lineNormalized - 0.5) * config.height;

    const acc = { keep: 1, weight: 0, targetY: 0, zSum: 0 };

    for (let s = 0; s < ARC_SAMPLES; s++) {

        const x = (s / (ARC_SAMPLES - 1) - 0.5) * config.width;

        acc.keep = 1;
        acc.weight = 0;
        acc.targetY = 0;
        acc.zSum = 0;

        for (const source of sources) samplePressure(source, x, baseY, acc);

        const pressure = 1 - acc.keep;
        const targetY = acc.weight > 1e-4 ? acc.targetY / acc.weight : baseY;

        arcX[s] = x;

        arcY[s] =
            baseY + (targetY - baseY) * config.compression * pressure +
            Math.sin(x * config.waveFrequency + lineId * 0.13 + time) * config.wave * pressure;

        arcZ[s] = Math.min(acc.zSum, 1) * config.depth;

        arcLength[s] = s === 0 ? 0 : arcLength[s - 1] + Math.hypot(
            arcX[s] - arcX[s - 1],
            arcY[s] - arcY[s - 1],
            arcZ[s] - arcZ[s - 1]
        );
    }

    return arcLength[ARC_SAMPLES - 1];
}

// Равный шаг по длине линии: для каждой точки ищем t по таблице длины дуги
function updateDots(time) {

    const u = uniforms;
    const density = Math.round(config.density);

    const sources = config.points.map(p => [p.x, p.y, p.width, p.strength]);

    if (u.uCursor.value.w > 0.001) {
        sources.push(u.uCursor.value.toArray());
    }

    const lineGap = config.height / Math.max(density - 1, 1);
    const spacing = Math.max(lineGap * config.dotSpacing, 1e-3);

    const tArray = dotT.array;
    const lineArray = dotLine.array;

    let count = 0;

    for (let line = 0; line < density && count < MAX_DOTS; line++) {

        const total = buildArcTable(line, sources, time);

        const dotsOnLine = Math.min(Math.floor(total / spacing) + 1, Math.floor(MAX_DOTS / density));

        // центрируем ряд, чтобы поле было симметричным
        let target = (total - (dotsOnLine - 1) * spacing) / 2;
        let s = 1;

        for (let k = 0; k < dotsOnLine && count < MAX_DOTS; k++) {

            while (s < ARC_SAMPLES - 1 && arcLength[s] < target) s++;

            const l0 = arcLength[s - 1];
            const l1 = arcLength[s];
            const f = l1 > l0 ? (target - l0) / (l1 - l0) : 0;

            tArray[count] = (s - 1 + THREE.MathUtils.clamp(f, 0, 1)) / (ARC_SAMPLES - 1);
            lineArray[count] = line;

            count++;
            target += spacing;
        }
    }

    dotGeometry.instanceCount = count;

    for (const attribute of [dotT, dotLine]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, count);
        attribute.needsUpdate = true;
    }
}


  const panel=document.querySelector('#pressureOptions');
  const canvas=renderer.domElement;
  const bindings=[];
  const pointBindings=[];
  const handles=[];
  let previous=0,dirty=true;
  const editor=panel?createEditor():null;
  function createEditor(){
    function element(parent,tag,text){
      const node=document.createElement(tag);
      if(text)node.textContent=text;
      parent.append(node);
      return node;
    }
    function folder(parent,title,open=false){
      const node=element(parent,'details');
      node.open=open;
      element(node,'summary',title);
      return node;
    }
    function action(parent,label,fn){
      const btn=element(parent,'button',label);
      btn.type='button';
      btn.onclick=fn;
      return btn;
    }
    function select(parent,label,items,onChange){
      const row=element(parent,'label',label);
      row.className='bar';
      const input=element(row,'select');
      for(const [key,name] of Object.entries(items))element(input,'option',name).value=key;
      input.onchange=()=>onChange(input.value);
      return input;
    }
    function field(parent,key,label,type='checkbox'){
      const row=element(parent,'label');
      const input=element(row,'input');
      input.type=type;
      input.name=key;
      row.append(label);
      const prop=type==='checkbox'?'checked':'value';
      bindings.push(()=>input[prop]=config[key]);
      input.oninput=()=>{
        config[key]=input[prop];
        if(type==='color'||key==='additive')customScheme();
        apply();
      };
    }
    function range(parent,key,label,point){
      const row=element(parent,'label',label);
      row.className='param';
      const slider=element(row,'input'),out=element(row,'output');
      const [min,max,step=.01]=(point?pressurePointRanges:pressureRanges)[key];
      Object.assign(slider,{name:key,type:'range',min,max,step});
      const state=point||config;
      const sync=()=>{
        slider.value=state[key];
        out.value=Number(state[key].toFixed(4));
      };
      (point?pointBindings:bindings).push(sync);
      slider.oninput=()=>{
        state[key]=slider.valueAsNumber;
        out.value=slider.value;
        apply();
      };
      return row;
    }
    function ranges(parent,labels){
      for(const [key,label] of Object.entries(labels))range(parent,key,label);
    }
    const options=panel.querySelector('.options');
    field(options,'enabled','Включить');
    field(options,'animation','Анимация');
    const presets=folder(panel,'Пресеты');
    const preset=select(presets,'Стиль',{},name=>{
      if(!name)return;
      try{
        const data=name.startsWith('user:')?saved.get(name.slice(5)):BUILTIN_PRESETS[name];
        loadField(data);
        preset.value=name;
        notice.textContent='';
      }catch(error){notice.textContent=error.message}
    });
    const position=folder(panel,'Положение и поле',true);
    ranges(position,{x:'X, мм',y:'Y, мм',z:'Z, мм',scale:'Масштаб',density:'Плотность',width:'Ширина',height:'Высота'});
    const structure=folder(panel,'Линии и точки',true);
    const mode=select(structure,'Режим',{Lines:'Линии',Dots:'Точки'},value=>{
      config.mode=value;
      apply();
    });
    range(structure,'opacity','Видимость');
    const lineRows=element(structure,'div'),dotRows=element(structure,'div');
    ranges(lineRows,{lineWidth:'Толщина, px',thinning:'Истончение'});
    const widthHint=element(lineRows,'div');
    widthHint.className='hint';
    let displayedWidth;
    ranges(dotRows,{dotSpacing:'Шаг ×',dotSize:'Размер, px',dotGrowth:'Рост точек'});
    ranges(folder(panel,'Давление и глубина'),{compression:'Сжатие',focusWidth:'Ширина фокуса',
      falloff:'Спад давления',depth:'Глубина',depthFalloff:'Спад глубины'});
    const pointsPanel=folder(panel,'Точки давления');
    const countSelect=select(pointsPanel,'Количество',Object.fromEntries(vectors.map((_,i)=>[i+1,i+1])),value=>{
      const n=Number(value);
      while(config.points.length<n)config.points.push({x:0,y:0,width:1,strength:1});
      config.points.length=n;
      distribute();
    });
    action(pointsPanel,'Распределить равномерно',distribute);
    const pointRows=element(pointsPanel,'div');
    function distribute(){
      const n=config.points.length;
      config.points.forEach((p,i)=>{
        p.x=n===1?0:Number(((i/(n-1)-.5)*config.width*.6).toFixed(2));
        p.y=0;
      });
      rebuildPoints();
      apply();
    }
    ranges(folder(panel,'Поверхность'),{turbulence:'Турбулентность',turbulenceScale:'Масштаб шума',
      wave:'Волна',waveFrequency:'Частота волн'});
    const colors=folder(panel,'Цвет и свечение');
    const scheme=select(colors,'Палитра',Object.fromEntries(['Своя',...Object.keys(SCHEMES)].map(k=>[k,k])),name=>{
      const palette=SCHEMES[name];
      if(palette){
        config.color=palette.lineColor;
        config.glowColor=palette.glowColor;
        config.additive=palette.additive;
        setBackground(palette.background);
      }
      config.scheme=name;
      syncFields();
      apply();
    });
    function customScheme(){scheme.value=config.scheme='Своя'}
    const swatches=element(colors,'div');
    swatches.className='options';
    field(swatches,'color','Линии','color');
    field(swatches,'glowColor','Свечение','color');
    const bg=element(swatches,'label');
    const bgInput=element(bg,'input');
    bgInput.type='color';
    bg.append('Фон сцены');
    bgInput.oninput=()=>setBackground(bgInput.value);
    field(swatches,'additive','Сложение');
    ranges(colors,{brightness:'Яркость',centerGlow:'Свечение'});
    const motion=folder(panel,'Анимация и управление');
    ranges(motion,{speed:'Скорость',cursorPressure:'Нажим курсора'});
    const toggle=element(motion,'div');
    toggle.className='options';
    field(toggle,'showHandles','Маркеры точек');
    const views=element(motion,'div');
    views.className='bar';
    action(views,'Вид спереди',()=>{
      const distance=camera.position.distanceTo(controls.target);
      controls.target.copy(mesh.position);
      camera.position.copy(mesh.position);
      camera.position.z+=distance;
      controls.update();
      invalidate();
    });
    action(views,'Сброс камеры',()=>document.querySelector('#home').click());
    // Field presets are independent of the fitting camera, lights and materials.
    const storageKey='solydlok-playground-pressure-v1';
    const notice=element(presets,'div');
    notice.className='hint';
    notice.setAttribute('role','status');
    const saved=new Map();
    try{
      for(const [name,data] of JSON.parse(localStorage.getItem(storageKey)||'[]')){
        if(typeof name==='string')saved.set(name,data);
      }
    }catch{notice.textContent='Локальные пресеты недоступны. Можно использовать JSON.'}
    function snapshot(){
      const settings={};
      for(const key of Object.keys(editorDefaults))settings[key]=config[key];
      settings.lineColor=config.color;
      settings.background=bgInput.value;
      return {config:settings,points:structuredClone(config.points)};
    }
    function refreshPresets(){
      preset.replaceChildren();
      element(preset,'option','Выбрать…').value='';
      for(const key of Object.keys(BUILTIN_PRESETS))element(preset,'option',key).value=key;
      for(const key of saved.keys())element(preset,'option','Мой · '+key).value='user:'+key;
    }
    refreshPresets();
    function storePresets(next){
      try{
        localStorage.setItem(storageKey,JSON.stringify([...next]));
        saved.clear();
        for(const [key,data] of next)saved.set(key,data);
        refreshPresets();
        notice.textContent='';
        return true;
      }catch{notice.textContent='Не удалось сохранить пресет в браузере.'}
    }
    const commands=element(presets,'div');
    commands.className='bar';
    action(commands,'Сохранить как…',()=>{
      const name=prompt('Название пресета')?.trim();
      if(!name||saved.has(name)&&!confirm('Заменить пресет «'+name+'»?'))return;
      if(storePresets(new Map(saved).set(name,snapshot())))preset.value='user:'+name;
    });
    action(commands,'Удалить',()=>{
      const key=preset.value.slice(5);
      if(!preset.value.startsWith('user:')||!saved.has(key)){
        notice.textContent='Выберите свой пресет для удаления.';
        return;
      }
      if(!confirm('Удалить пресет «'+key+'»?'))return;
      const next=new Map(saved);
      next.delete(key);
      storePresets(next);
    });
    function download(blob,name){
      const link=document.createElement('a');
      link.href=URL.createObjectURL(blob);
      link.download='Pressure-Lines.'+name;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    }
    const files=element(presets,'div');
    files.className='bar';
    action(files,'Загрузить JSON',()=>document.querySelector('#load').click());
    action(files,'JSON поля ↓',()=>download(new Blob([JSON.stringify(snapshot(),null,2)],{type:'application/json'}),'json'));

    const png=folder(panel,'PNG поля');
    let exportScale=2;
    const scaleSelect=select(png,'Масштаб',{1:'1×',2:'2×',3:'3×',4:'4×'},value=>exportScale=Number(value));
    scaleSelect.value='2';
    const transparent=element(png,'label');
    const alpha=element(transparent,'input');
    alpha.type='checkbox';
    transparent.append(' Прозрачный фон');
    const pngStatus=element(png,'div');
    pngStatus.className='hint';
    action(png,'Скачать PNG ↓',()=>{
      // Reuse the live renderer and camera, drawing only the pressure field.
      const width=canvas.clientWidth*exportScale,height=canvas.clientHeight*exportScale;
      if(Math.max(width,height)>renderer.capabilities.maxTextureSize||width*height>32000000){
        pngStatus.textContent='Слишком большой кадр. Уменьшите масштаб.';
        return;
      }
      const target=new THREE.WebGLRenderTarget(width,height,{depthBuffer:false});
      const oldTarget=renderer.getRenderTarget(),oldColor=renderer.getClearColor(new THREE.Color());
      const oldAlpha=renderer.getClearAlpha(),oldSize=uniforms.uResolution.value.clone();
      const oldRatio=uniforms.uPixelRatio.value;
      const onlyField=new THREE.Scene();
      const copy=mesh.clone();
      copy.visible=true;
      onlyField.add(copy);
      try{
        pngStatus.textContent='';
        if(config.mode==='Dots'&&dirty)updateDots(uniforms.uTime.value);
        uniforms.uResolution.value.set(width,height);
        uniforms.uPixelRatio.value=exportScale;
        if(config.mode==='Lines')updateLineWidth();
        renderer.setRenderTarget(target);
        renderer.setClearColor(alpha.checked?0:new THREE.Color().setHex(parseInt(bgInput.value.slice(1),16),THREE.LinearSRGBColorSpace),alpha.checked?0:1);
        renderer.render(onlyField,camera);
        const pixels=new Uint8Array(width*height*4);
        renderer.readRenderTargetPixels(target,0,0,width,height,pixels);
        const image=document.createElement('canvas');
        image.width=width;
        image.height=height;
        const ctx=image.getContext('2d');
        const output=ctx.createImageData(width,height);
        const stride=width*4;
        for(let y=0;y<height;y++){
          const row=pixels.subarray(y*stride,(y+1)*stride);
          if(alpha.checked)for(let i=0;i<stride;i+=4){
            const a=row[i+3];
            if(a)for(let k=i;k<i+3;k++)row[k]=Math.min(255,Math.round(row[k]*255/a));
          }
          output.data.set(row,(height-y-1)*stride);
        }
        ctx.putImageData(output,0,0);
        image.toBlob(blob=>{
          if(blob)download(blob,'png');
          else pngStatus.textContent='Ошибка экспорта PNG.';
        });
      }catch{pngStatus.textContent='Не удалось создать PNG. Уменьшите масштаб.'}
      finally{
        renderer.setRenderTarget(oldTarget);
        renderer.setClearColor(oldColor,oldAlpha);
        uniforms.uResolution.value.copy(oldSize);
        uniforms.uPixelRatio.value=oldRatio;
        target.dispose();
        invalidate();
      }
    });
    action(panel,'Сбросить Pressure Lines',()=>reset());

    // Project onto the field's local XY plane, independently of the fitting and OrbitControls.
    const raycaster=new THREE.Raycaster(),ndc=new THREE.Vector2();
    const plane=new THREE.Plane(new THREE.Vector3(0,0,1),0);
    const inverse=new THREE.Matrix4(),hit=new THREE.Vector3(),screen=new THREE.Vector3();
    function localHit(event){
      const rect=canvas.getBoundingClientRect();
      ndc.set(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height);
      raycaster.setFromCamera(ndc,camera);
      raycaster.ray.applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
      return raycaster.ray.intersectPlane(plane,hit);
    }
    function clearCursor(){
      if(cursor.w){cursor.w=0;dirty=true;invalidate()}
    }
    canvas.addEventListener('pointermove',event=>{
      if(!config.enabled||!config.cursorPressure||event.buttons||!localHit(event)||
         Math.abs(hit.x)>config.width/2||Math.abs(hit.y)>config.height/2)return clearCursor();
      cursor.set(hit.x,hit.y,1,config.cursorPressure);
      dirty=true;
      invalidate();
    });
    for(const name of ['pointerleave','pointerdown','pointercancel'])canvas.addEventListener(name,clearCursor);
    function rebuildPoints(){
      pointRows.replaceChildren();
      pointBindings.length=0;
      countSelect.value=config.points.length;
      for(const handle of handles)handle.remove();
      handles.length=0;
      config.points.forEach((point,i)=>{
        const title='Точка '+(i+1);
        const group=folder(pointRows,title,config.points.length<=2);
        for(const [key,label] of Object.entries({x:'X',y:'Y',width:'Ширина ×',strength:'Сила'})){
          range(group,key,label,point);
        }
        const handle=action(canvas.parentElement,String(i+1),()=>{
          panel.open=pointsPanel.open=group.open=true;
        });
        handle.className='pressure-handle';
        handle.title=title+' — перетащите для перемещения';
        handle.hidden=true;
        handle.onpointerdown=e=>{
          if(e.button===0)handle.setPointerCapture(e.pointerId);
        };
        handle.onpointermove=e=>{
          if(!handle.hasPointerCapture(e.pointerId)||!localHit(e))return;
          for(const key of ['x','y']){
            const [min,max]=pressurePointRanges[key];
            point[key]=Number(THREE.MathUtils.clamp(hit[key],min,max).toFixed(2));
          }
          pointBindings.forEach(sync=>sync());
          apply();
        };
        handles.push(handle);
      });
      pointBindings.forEach(sync=>sync());
    }
    function updateHandles(){
      camera.updateMatrixWorld();
      mesh.updateMatrixWorld();
      handles.forEach((handle,i)=>{
        const p=config.points[i];
        screen.set(p.x,p.y,0).applyMatrix4(mesh.matrixWorld).project(camera);
        handle.hidden=Math.max(Math.abs(screen.x),Math.abs(screen.y),Math.abs(screen.z))>1;
        handle.style.left=(screen.x+1)*50+'%';
        handle.style.top=(1-screen.y)*50+'%';
      });
    }
    function syncFields(){
      bindings.forEach(sync=>sync());
      mode.value=config.mode;
      scheme.value=config.scheme;
    }
    return {
      updateHandles,
      showWidth(width){
        const value=width.toFixed(2);
        if(value===displayedWidth)return;
        displayedWidth=value;
        widthHint.textContent='При текущем зуме до истончения — '+value+' px. В JSON сохраняется значение ползунка.';
      },
      reset(){preset.value='';rebuildPoints();syncFields()},
      mode(dots){lineRows.hidden=dots;dotRows.hidden=!dots},
      backgroundChanged(color){
        bgInput.value=color;
        if(SCHEMES[config.scheme]?.background.toLowerCase()!==color.toLowerCase())customScheme();
      }
    };
  }
  // lines-compare.json at 900 CSS px height, measured at the fitting origin.
  const referencePxPerMM=13.60789655;
  const viewport=new THREE.Vector2();
  function updateLineWidth(){
    camera.updateMatrixWorld();
    const depth=-camera.matrixWorldInverse.elements[14];
    const height=renderer.getSize(viewport).y;
    const pxPerMM=height*camera.projectionMatrix.elements[5]/(2*Math.max(camera.near,depth));
    uniforms.uLineWidth.value=config.lineWidth*(depth>camera.near?pxPerMM/referencePxPerMM:1);
    editor?.showWidth(uniforms.uLineWidth.value);
  }
  function apply(){
    mesh.visible=config.enabled;
    mesh.position.set(config.x,config.z,-config.y);
    mesh.scale.set(5.5,3.8,-2).multiplyScalar(config.scale);
    mesh.updateMatrixWorld();
    const dots=config.mode==='Dots';
    editor?.mode(dots);
    mesh.geometry=dots?dotGeometry:geometry;
    mesh.material=dots?dotMaterial:material;
    mesh.material.blending=config.additive?THREE.AdditiveBlending:THREE.NormalBlending;
    for(const key of shaderKeys)scalar[key].value=config[key];
    uniforms.uPointCount.value=config.points.length;
    config.points.forEach((p,i)=>vectors[i].set(p.x,p.y,p.width,p.strength));
    if(cursor.w)cursor.w=config.enabled?config.cursorPressure:0;
    if(!config.showHandles||!config.enabled)handles.forEach(handle=>handle.hidden=true);
    for(const [key,name] of [['color','uColor'],['glowColor','uGlowColor']]){
      uniforms[name].value.setHex(parseInt(config[key].slice(1),16),THREE.LinearSRGBColorSpace);
    }
    geometry.setDrawRange(0,config.density*(SEGMENTS-1)*6);
    dirty=true;
    invalidate();
  }
  function reset(values={}){
    Object.assign(config,structuredClone({...defaults,...values}));
    cursor.w=0;
    uniforms.uTime.value=0;
    previous=0;
    editor?.reset();
    apply();
  }
  function loadField(data){
    const raw={...editorDefaults,...data.config,points:data.points};
    const values=readPressure({...raw,color:raw.lineColor});
    if(typeof raw.background!=='string'||!/^#[0-9a-f]{6}$/i.test(raw.background))throw Error('Некорректный фон');
    setBackground(raw.background);
    const {x,y,z,scale}=config;
    reset({...values,x,y,z,scale});
  }
  reset();
  // Reuse the same ribbon vertices and shader. Retain both endpoints of every line.
  const detailIndices=new Map([[1,geometry.index]]);
  function setLineStep(step){
    if(config.mode!=='Lines')return;
    if(!detailIndices.has(step)){
      const edges=Math.ceil((SEGMENTS-1)/step);
      const data=new Uint32Array(MAX_LINES*edges*6);
      let k=0;
      for(let row=0;row<MAX_LINES;row++){
        for(let j=0;j<SEGMENTS-1;j+=step){
          const a=(row*SEGMENTS+j)*2,b=(row*SEGMENTS+Math.min(j+step,SEGMENTS-1))*2;
          data[k++]=a;data[k++]=b;data[k++]=a+1;
          data[k++]=a+1;data[k++]=b;data[k++]=b+1;
        }
      }
      detailIndices.set(step,new THREE.BufferAttribute(data,1));
    }
    geometry.setIndex(detailIndices.get(step));
    geometry.setDrawRange(0,config.density*Math.ceil((SEGMENTS-1)/step)*6);
  }
  return {config,reset,loadField,setLineStep,
    backgroundChanged(color){editor?.backgroundChanged(color)},
    update(){
      if(!mesh.visible)return;
      if(config.mode==='Lines')updateLineWidth();
      if(config.showHandles)editor?.updateHandles();
      const now=performance.now(),dt=Math.min(.05,(now-previous)/1000);
      previous=now;
      const moving=config.animation&&config.speed>0;
      if(moving)uniforms.uTime.value+=dt*config.speed;
      if(config.mode==='Dots'&&(moving||dirty))updateDots(uniforms.uTime.value);
      dirty=false;
      renderer.getDrawingBufferSize(uniforms.uResolution.value);
      uniforms.uPixelRatio.value=renderer.getPixelRatio();
      if(moving)invalidate();
    }
  };
}

// A single set of limits for panel sliders and imported JSON.
const pressureRanges={
  x:[-100,100,.5],y:[-100,100,.5],z:[-100,100,.5],scale:[.2,4,.05],
  density:[10,300,1],width:[8,30],height:[4,20],compression:[0,.98],focusWidth:[.3,6],
  falloff:[.5,6],depth:[0,6],depthFalloff:[.5,4],turbulence:[0,.5,.001],
  turbulenceScale:[.2,5],wave:[0,.5,.001],waveFrequency:[.2,5],opacity:[0,1],
  lineWidth:[.25,6,.05],thinning:[0,.9],dotSpacing:[.5,6,.05],dotSize:[.5,8,.1],
  dotGrowth:[0,4],brightness:[0,3],centerGlow:[0,3],speed:[0,1.5],cursorPressure:[0,1]
};
const pressurePointRanges={x:[-15,15],y:[-10,10],width:[.2,3],strength:[0,1]};
function readPressure(raw){
  function check(valid,key){
    if(!valid)throw Error('Некорректный параметр Pressure Lines «'+key+'».');
  }
  function numbers(obj,ranges,required=false){
    check(obj&&typeof obj==='object'&&!Array.isArray(obj),'поле');
    const result={};
    for(const [key,[min,max]] of Object.entries(ranges)){
      if(!required&&!(key in obj))continue;
      const n=obj[key];
      check(Number.isFinite(n)&&n>=min&&n<=max,key);
      result[key]=n;
    }
    return result;
  }
  const out=numbers(raw,pressureRanges);
  if('density' in raw)check(Number.isInteger(raw.density),'density');
  for(const key of ['enabled','animation','showHandles','additive'])if(key in raw){
    check(typeof raw[key]==='boolean',key);
    out[key]=raw[key];
  }
  for(const key of ['color','glowColor'])if(key in raw){
    check(typeof raw[key]==='string'&&/^#[0-9a-f]{6}$/i.test(raw[key]),key);
    out[key]=raw[key];
  }
  for(const [key,allowed] of Object.entries({mode:['Lines','Dots'],
    scheme:['Своя','Сталь','Петроль','Акцент Warm Red','Светлая']}))if(key in raw){
    check(allowed.includes(raw[key]),key);
    out[key]=raw[key];
  }
  if('points' in raw){
    check(Array.isArray(raw.points)&&raw.points.length>=1&&raw.points.length<=8,'точки');
    out.points=raw.points.map(p=>numbers(p,pressurePointRanges,true));
  }
  return out;
}
