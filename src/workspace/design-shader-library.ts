// Original single-pass materials. Compose source here because the shared
// WebGL validator allows one main(), with no GLSL helper functions or loops.
// p uses the shorter edge as a unit, uv spans the entire rectangle.
type Material = string | { uniforms: string; body: string };

function fragment(material: Material) {
  const { uniforms, body } = typeof material === "string" ? { uniforms: "", body: material } : material;
  const timed = body.includes("u_time");
  const texture = body.includes("grain");
  return `uniform vec2 u_resolution;
uniform float scale;
uniform vec4 tint;
${uniforms}${timed ? "uniform float u_time;\n" : ""}void main() {
  vec2 size = max(u_resolution, vec2(1.0));
  float zoom = scale > 0.0 ? clamp(scale, 0.05, 32.0) : 1.0;
  float px = zoom / min(size.x, size.y);
  vec2 p = (gl_FragCoord.xy - size * 0.5) * px;
  vec2 uv = (gl_FragCoord.xy / size - 0.5) * zoom + 0.5;
  float alpha = 1.0;
${texture ? "  float grain = fract(sin(dot(floor(gl_FragCoord.xy * zoom), vec2(43.17,17.57))) * 12913.7) - 0.5;\n" : ""}${body
    .trim()
    .split("\n")
    .map((line) => "  " + line.trim())
    .join("\n")}
  vec3 rgb = clamp(c, 0.0, 1.0) * mix(vec3(1.0), tint.rgb, clamp(tint.a, 0.0, 1.0));
  gl_FragColor = vec4(rgb, clamp(alpha, 0.0, 1.0));
}`;
}

// Smooth lattice noise. The four corners are hashed together, then blended
// with a cubic ramp so the same field can shape both stone and cloth.
function noise(id: string, point: string) {
  return `vec2 ${id}Q = ${point};
  vec2 ${id}F = fract(${id}Q);
  ${id}F *= ${id}F * (3.0 - 2.0 * ${id}F);
  vec4 ${id}H = fract(sin(dot(floor(${id}Q), vec2(31.7,91.1)) + vec4(0.0,31.7,91.1,122.8)) * 8173.57);
  vec2 ${id}X = mix(${id}H.xz, ${id}H.yw, ${id}F.x);
  float ${id} = mix(${id}X.x, ${id}X.y, ${id}F.y);`;
}

// Keep numeric defaults with the declarations so the renderer can supply
// them for omitted controls while still allowing an explicit zero.
type Control = number | string | false | [number, number];

function sampled(defaults: Record<string, Control>, body: string): Material {
  const uniforms = ["uniform sampler2D u_image;"];
  const locals: string[] = [];
  for (const [name, value] of Object.entries(defaults)) {
    const key = "u_" + name;
    if (typeof value === "number") {
      uniforms.push(`/* @default ${value} */ uniform float ${key};`);
      locals.push(`float k_${name} = ${key};`);
    } else if (typeof value === "string") {
      uniforms.push(`uniform vec4 ${key};`);
      const rgb = [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16) + ".0");
      locals.push(`vec3 k_${name} = mix(vec3(${rgb.join(",")})/255.0, ${key}.rgb, clamp(${key}.a,0.0,1.0));`);
    } else if (Array.isArray(value)) {
      uniforms.push(`/* @default ${value.join(" ")} */ uniform vec2 ${key};`);
      locals.push(`vec2 k_${name} = ${key};`);
    } else {
      uniforms.push(`uniform bool ${key};`);
    }
  }
  // Keep the input aligned to its layer as scale changes. Apply zoom only
  // to the effect, and preserve the source mask even at refracted edges.
  return {
    uniforms: uniforms.join("\n") + "\n",
    body: `vec2 at = gl_FragCoord.xy / u_resolution.xy;
      vec2 texel = 1.0 / size;
      vec4 src = texture2D(u_image, at);
      vec3 luma = vec3(0.2126,0.7152,0.0722);
      alpha = src.a;
      ${locals.join("\n")}
      ${body.trim()}`
  };
}

// Both snippets take normalized coordinates and pixel distances.
function dispersion(point: string, offset: string) {
  return `vec2 centerUV = ${point};
    vec2 splitUV = (${offset}) * texel;
    vec3 c = vec3(texture2D(u_image,centerUV+splitUV).r,
                  texture2D(u_image,centerUV).g,
                  texture2D(u_image,centerUV-splitUV).b);`;
}

function diffuse(point: string, radius: string) {
  return `vec2 centerUV = ${point};
    vec2 delta = (${radius}) * texel;
    vec2 crossDelta = vec2(delta.x,-delta.y);
    vec3 c = 0.4*texture2D(u_image,centerUV).rgb
           + 0.15*(texture2D(u_image,centerUV+delta).rgb + texture2D(u_image,centerUV-delta).rgb
                 + texture2D(u_image,centerUV+crossDelta).rgb + texture2D(u_image,centerUV-crossDelta).rgb);`;
}

function filmLeak(image: boolean) {
  return sampled(
    {
      leakColor1: "#fc3d18",
      leakColor2: "#ffda82",
      leakIntensity: 0.84,
      grain: 0.07,
      dust: 0.015,
      scratches: 0.14
    },
    `${
      image
        ? `float x = abs(uv.x+0.12*uv.y-0.07+0.03*sin(7.0*uv.y));
        float y = length((uv-vec2(0.02,0.24))*vec2(1.3,0.74));
        vec3 leak = k_leakColor1*exp(-6.5*x)+k_leakColor2*exp(-5.3*y);`
        : `float x = abs(uv.y-0.9+0.25*uv.x+0.07*cos(3.5*uv.x));
        float y = length((uv-vec2(1.1,0.8))*vec2(0.8,1.4));
        vec3 leak = k_leakColor1*exp(-3.5*y)+k_leakColor2*exp(-23.0*x-1.5*(1.0-uv.x));`
    }
      float strip = floor(gl_FragCoord.x*zoom+0.23*sin(9.0*uv.y));
      float scratch = step(0.984,fract(sin(strip*73.49)*4717.0))*k_scratches;
      float dust = step(0.5-clamp(k_dust,0.0,1.0),grain);
      vec3 c = src.rgb + (1.0-src.rgb)*clamp(k_leakIntensity*leak,0.0,1.0);
      c += grain*k_grain + dust*0.18 + scratch*(0.65+grain);`
  );
}

const materials: Record<string, Material> = {
  "color-field": `
    vec2 q = uv + 0.11 * sin(uv.yx * 5.0 + vec2(1.1, 3.4));
    vec3 c = mix(vec3(0.18,0.12,0.43), vec3(0.31,0.68,0.95), smoothstep(0.0,0.96,q.y));
    c = mix(c, vec3(1.0,0.45,0.43), exp(-3.8 * dot(q - vec2(0.78,0.2), q - vec2(0.78,0.2))));
    c = mix(c, vec3(1.0,0.9,0.59), exp(-12.0 * dot(q - vec2(0.21,0.76), q - vec2(0.21,0.76))));
    c += grain * 0.027;`,
  aurora: `
    float x = p.x + 0.08 * sin(u_time * 0.3 + uv.y * 2.0);
    float lift = p.y + 0.08 * sin(8.0*x - 0.27*u_time) + 0.17 * sin(3.7*x + 0.15*u_time);
    float rays = 0.83 + 0.08 * sin(141.0*x) + 0.09 * sin(68.0*x + 3.0 * sin(18.0*x));
    float veil = exp(-max(lift,0.0)*5.5) * smoothstep(-0.075,0.005,lift) * rays;
    vec3 c = mix(vec3(0.012,0.026,0.10),vec3(0.08,0.036,0.19),uv.y);
    c += veil * mix(vec3(0.07,1.0,0.66),vec3(0.48,0.32,1.0),smoothstep(-0.2,0.38,x));
    c += 0.19*vec3(0.24,0.53,0.71)*exp(-14.0*abs(lift+0.065)) + grain*0.019;`,
  "cobalt-glow": `
    vec2 q = vec2(p.x + p.y * 0.35,p.y - p.x * 0.35);
    float d = length((q - vec2(-0.06,0.04))*vec2(0.64,1.45));
    float band = exp(-abs(q.y - 0.045 + 0.075*cos(4.5*q.x))*20.0 - q.x*q.x*3.4);
    vec3 c = vec3(0.007,0.018,0.06) + vec3(0.005,0.22,1.22)*exp(-d*d*8.0);
    c += band*vec3(0.18,0.62,1.0) + pow(band,5.0)*vec3(0.60,0.5,0.2);`,
  "speed-streaks": `
    float row = (p.y - p.x * 0.33) * 83.0;
    float seed = fract(sin(floor(row)*12.788)*3121.07);
    float u = fract(uv.x * (0.36+0.87*seed) - u_time*(0.25+0.35*seed) + seed*11.0);
    float line = pow(u,4.0+seed*13.0) * (1.0 - abs(fract(row)*2.0-1.0));
    vec3 c = vec3(0.025,0.009,0.042) + vec3(0.42,0.053,0.0)*exp(-abs(row)*0.1);
    c += line*mix(vec3(1.25,0.18,0.025),vec3(1.8,1.65,0.94),seed*seed)*2.0;`,
  thermal: `
    float a = sin(p.x * 5.4 + 2.0 * sin(5.0*p.y)) + cos(p.y * 6.7 - 3.0*p.x);
    float heat = 0.5 + 0.23 * sin(2.9*a) + 0.12*a;
    vec3 c = mix(vec3(0.026,0.02,0.19),vec3(0.48,0.07,0.76),smoothstep(0.0,0.36,heat));
    c = mix(c,vec3(0.97,0.14,0.18),smoothstep(0.34,0.67,heat));
    c = mix(c,vec3(1.0,0.99,0.41),smoothstep(0.65,0.95,heat));
    c += 0.055 * cos(94.0*heat) + 0.033*grain;`,
  earth: `
    vec2 globe = (p - vec2(0.16,-0.82))*vec2(0.89,1.0);
    float horizon = 1.0 - length(globe);
    vec2 mapUV = globe/(1.15 + sqrt(max(0.0,horizon)));
    ${noise("rock", "mapUV*8.0")}
    ${noise("cloud", "mapUV*vec2(26.0,44.0)")}
    float land = smoothstep(0.55,0.62,rock + 0.15*cloud);
    vec3 sea = mix(vec3(0.018,0.088,0.19),vec3(0.08,0.38,0.54),rock);
    vec3 planet = mix(sea,vec3(0.25,0.36,0.22) + cloud*0.17,land);
    planet = mix(planet,vec3(0.94,0.98,1.0),smoothstep(0.64,1.06,cloud + 0.15*rock));
    vec3 c = mix(vec3(0.007,0.02,0.06) + 0.62*step(0.498,grain),planet,smoothstep(-px,px,horizon));
    c += vec3(0.32,0.69,1.0)*exp(-36.0*abs(horizon));`,
  "geo-pattern": `
    vec2 q = p * 5.0;
    vec2 id = floor(q), f = fract(q);
    f.x = mix(f.x,1.0-f.x,mod(id.y,2.0));
    float turn = mod(id.x + 2.0*id.y,3.0);
    vec3 ink = mix(vec3(0.09,0.24,0.24),vec3(0.89,0.27,0.16),step(1.0,turn));
    ink = mix(ink,vec3(0.95,0.67,0.21),step(2.0,turn));
    float edge = mix(f.x + f.y,length(f),mod(id.x+id.y,2.0));
    vec3 c = mix(ink,vec3(0.98,0.92,0.80),smoothstep(0.98,1.02,edge));
    c = mix(c,vec3(0.06,0.13,0.15),1.0-smoothstep(0.22,0.24,length(f)));`,
  "oval-stagger": `
    vec2 q = p*vec2(10.0,5.0);
    q.x += mod(floor(q.y),2.0)*0.5;
    vec2 f = fract(q)-0.5;
    float r = length(f*vec2(2.6,2.28));
    vec3 ink = mix(vec3(0.92,0.18,0.19),vec3(1.0,0.65,0.44),step(0.5,mod(floor(q.x)+floor(q.y),4.0)));
    vec3 c = mix(ink,vec3(0.25,0.045,0.13),smoothstep(0.89,1.02,r));
    c *= 0.72 + 0.28*smoothstep(-0.25,0.09,f.y);`,
  silk: `
    float x = 8.0*p.x + 4.0*p.y + 0.65*sin(8.0*p.y-2.5*p.x);
    float fold = 0.5 + 0.5*sin(2.4*x+0.7*sin(x));
    float gloss = pow(0.5+0.5*cos(2.4*x+0.7*sin(x)-0.55),6.0);
    vec3 c = mix(vec3(0.20,0.09,0.19),vec3(0.87,0.61,0.71),fold);
    c += vec3(0.56,0.40,0.26)*gloss + 0.014*grain;`,
  "electric-aurora": `
    float angle = atan(p.y,p.x+0.0001);
    float phase = 5.0*angle + 0.7*u_time;
    float radius = 0.32 + 0.068*sin(phase) + 0.026*cos(11.0*angle - u_time);
    float d = abs(length(p)-radius-0.014*sin(35.0*angle+phase));
    vec3 energy = mix(vec3(0.84,0.035,1.0),vec3(0.04,0.9,1.0),0.5+0.5*cos(3.0*angle));
    vec3 c = vec3(0.041,0.009,0.105) + energy*(0.64*exp(-18.0*d)+0.75*exp(-82.0*d));
    c += vec3(0.88,0.88,1.0)*exp(-220.0*d);`,
  "heated-shapes": `
    float a = length(p - vec2(-0.20,0.07))-0.205;
    float b = length(p - vec2(0.17,-0.11))-0.155;
    float d = -0.08*log(exp(-12.5*min(a,5.0)) + exp(-12.5*min(b,5.0)));
    d = min(d,length(p-vec2(0.29,0.22))-0.073);
    vec3 c = mix(vec3(0.91,0.17,0.045),vec3(0.15,0.018,0.10),smoothstep(-0.025,0.03,d));
    c += vec3(1.0,0.25,0.025)*exp(-13.0*abs(d));
    c += vec3(0.82,0.71,0.31)*exp(-48.0*abs(d+0.021));`,

  paper: `
    ${noise("mottle", "p*5.0")}
    ${noise("fiber", "p*vec2(28.0,133.0)")}
    vec3 c = vec3(0.956,0.931,0.856) + 0.056*(mottle-0.5) + 0.035*(fiber-0.5);
    c += grain*0.083 - 0.16*step(0.489,grain)*fiber;`,
  linen: `
    vec2 q = p*62.0;
    vec2 thread = sin(6.283*q)*0.5+0.5;
    float weave = step(0.0,cos(3.14159*(floor(q.x)+floor(q.y))));
    float light = mix(thread.x,thread.y,weave) + 0.5*thread.x*thread.y;
    vec3 c = vec3(0.64,0.55,0.44) + light*0.14 + 0.075*grain;`,
  plaster: `
    ${noise("lime", "p*8.0")}
    ${noise("grit", "p*49.0")}
    float pit = smoothstep(0.81,0.99,grit);
    vec3 c = vec3(0.81,0.79,0.75) + 0.19*(lime-0.5) + 0.10*grit;
    c += 0.07*grain - 0.28*pit + 0.052*exp(-35.0*abs(grit-0.78));`,
  "brushed-metal": `
    float drag = fract(sin(floor(gl_FragCoord.y)*7.393)*7234.0);
    float sheen = 0.47+0.28*cos(p.x*8.4 - p.y) + 0.12*cos(p.x*15.7+0.33);
    vec3 c = vec3(0.88,0.92,0.99)*(sheen+0.18*drag + 0.06*grain);
    c += 0.17*exp(-18.0*abs(p.x+0.18));`,
  "print-dots": `
    vec2 q = p * 29.0;
    float blue = length(fract(q)-0.5);
    float red = length(fract(mat2(0.866,0.5,-0.5,0.866)*q+0.1)-0.5);
    float yellow = length(fract(mat2(0.5,0.866,-0.866,0.5)*q)-0.5);
    vec3 c = vec3(0.99,0.94,0.83);
    c.r *= 0.18+0.82*smoothstep(0.29,0.36,blue+0.12*sin(5.0*p.x));
    c.g *= 0.19+0.81*smoothstep(0.29,0.36,red-0.14*sin(5.0*p.y));
    c.b *= 0.21+0.79*smoothstep(0.30,0.37,yellow+0.11*cos(5.0*p.x+p.y));`,
  "fine-grid": `
    vec2 grid = abs(fract(p*18.0 + 0.5)-0.5);
    vec2 unit = abs(fract(p*3.6 + 0.5)-0.5);
    float hair = 1.0-smoothstep(0.008,0.055+px*7.0,min(grid.x,grid.y));
    float ruler = 1.0-smoothstep(0.003,0.015+px*2.0,min(unit.x,unit.y));
    vec3 c = vec3(0.035,0.105,0.20) + vec3(0.23,0.56,0.75)*(hair*0.27+ruler*0.4);
    c += 0.55*(1.0-smoothstep(0.02,0.04,length(unit)));`,
  duotone: sampled(
    { dark: "#182444", light: "#ffc88e", contrast: 1.12, grain: 0.035 },
    `float tone = (dot(src.rgb,luma)-0.5)*k_contrast + 0.5;
     vec3 c = mix(k_dark,k_light,clamp(tone+grain*k_grain,0.0,1.0));`
  ),
  halftone: sampled(
    { paperColor: "#fff6e1", dotSize: 5, brightness: 0.04, contrast: 1.2, colorOffset: 0.65 },
    `float pitch = max(abs(k_dotSize)/zoom,1.0);
     mat2 screenAngle = mat2(0.8660254,0.5,-0.5,0.8660254);
     vec2 point = screenAngle*gl_FragCoord.xy/pitch;
     vec2 cell = floor(point)+0.5;
     vec3 ink = texture2D(u_image,(cell*screenAngle)*pitch*texel).rgb;
     ink = clamp((mix(ink,src.rgb,0.28)-0.5)*k_contrast + 0.5 + k_brightness,0.0,1.0);
     vec3 dx = point.x-cell.x+vec3(-1.0,0.0,1.0)*k_colorOffset/pitch;
     vec3 dist = sqrt(dx*dx+pow(abs(point.y-cell.y),2.0));
     vec3 radius = 0.64*sqrt(1.0-ink);
     float aa = 0.55/pitch;
     vec3 c = k_paperColor*smoothstep(radius-aa,radius+aa,dist);`
  ),
  dither: sampled(
    { darkColor: "#202731", lightColor: "#e7ecb2", cellSize: 2, style: 1, shades: 3, keepColor: false },
    `float pitch = max(1.0,abs(k_cellSize)/zoom);
     vec2 cell = floor(gl_FragCoord.xy/pitch);
     vec3 tone = texture2D(u_image,(cell+0.5)*pitch*texel).rgb;
     vec2 bits = mod(cell,2.0);
     float bayer = 0.125+0.5*abs(bits.x-bits.y)+0.25*bits.y;
     float threshold = k_style < 1.5 ? bayer : fract(sin(dot(cell,vec2(8.3,16.1)))*2419.0);
     float levels = clamp(floor(k_shades)-1.0,1.0,63.0);
     float index = floor(dot(tone,luma)*levels+threshold)/levels;
     vec3 c = u_keepColor ? floor(tone*levels+threshold)/levels : mix(k_darkColor,k_lightColor,index);`
  ),
  "film-leak-image": filmLeak(true),
  "fluted-glass": sampled(
    { ribWidth: 13, distortion: 3.8, frost: 0.23, colorSplit: 1.1 },
    `float freq = zoom/max(abs(k_ribWidth),1.0);
     float u = fract(gl_FragCoord.x*freq)-0.5;
     float slope = 2.0*u*(0.75+1.2*u*u);
     vec2 offset = vec2(slope*k_distortion,0.0)+vec2(0.8,-1.0)*grain*k_frost*3.0;
     ${dispersion("at+offset*texel/zoom", "vec2(slope*k_colorSplit,0.0)")}
     c += 0.18*pow(2.0*abs(u),6.0) + grain*k_frost*0.19 - slope*0.06;`
  ),
  "liquid-glass": sampled(
    { tint: "#b9e4ff" },
    `vec2 q = uv-0.5;
     vec2 corner = max(abs(q)-0.28,0.0);
     float rim = smoothstep(0.02,0.22,length(corner));
     vec2 normal = corner*sign(q);
     vec3 c = texture2D(u_image,at-normal*(0.12+rim*0.29)/zoom).rgb;
     float shine = pow(max(0.0,1.0-abs(0.55*q.x+q.y-0.27)),10.0);
     c = mix(c,k_tint,0.10+0.08*rim)+0.17*shine;
     c += (0.32+0.2*sign(q.y))*exp(-46.0*abs(length(corner)-0.20))-0.09*rim;`
  ),
  "soft-cap-glass": sampled(
    { bevel: 0.22, depth: 6, frost: 0.42, sheen: 0.3, rim: 0.49 },
    `vec2 q = 2.0*uv-1.0;
     vec2 s = q*q;
     float radius = pow(s.x*s.x+s.y*s.y,0.25);
     float bevel = clamp(abs(k_bevel),0.01,1.0);
     float cap = smoothstep(1.0-bevel,1.0,radius);
     vec2 normal = normalize(q*s+vec2(0.0001));
     vec2 ray = at-texel*k_depth*cap*normal/zoom;
     ${diffuse("ray", "abs(k_frost)*4.0")}
     float sheen = smoothstep(0.2,1.1,q.y-0.28*q.x);
     c += k_sheen*sheen*(1.0-c) + k_rim*exp(-36.0*abs(radius-0.95));
     c += 0.14*k_frost*grain - 0.13*cap;`
  ),
  "ribbed-glass": sampled(
    { rib: 8, refraction: 3, tint: "#c0ecd8", tintAmount: 0.19, horizontal: false },
    `vec2 axis = u_horizontal ? vec2(0.0,1.0) : vec2(1.0,0.0);
     float phase = 6.2831853*dot(axis,gl_FragCoord.xy)*zoom/max(1.0,abs(k_rib));
     vec2 shift = axis*sin(phase)*k_refraction*texel/zoom;
     vec3 c = texture2D(u_image,at+shift).rgb;
     c = mix(c,k_tint,clamp(k_tintAmount,0.0,1.0));
     c *= 0.94+0.13*sin(phase);
     c += 0.20*pow(0.5+0.5*cos(phase),6.0);`
  ),
  frost: sampled(
    { size: 2.2, frost: 0.62, blur: 2.3, refract: 5, edge: 0.19 },
    `vec2 cell = floor(gl_FragCoord.xy*zoom/max(1.0,abs(k_size)));
     vec2 crystals = fract(sin(vec2(dot(cell,vec2(52.2,13.1)),dot(cell,vec2(7.1,28.7))))*15417.6)-0.5;
     vec2 ray = at+texel*(k_refract*crystals+k_frost*vec2(grain,-grain))/zoom;
     ${diffuse("ray", "abs(k_blur)*(1.0+grain)")}
     vec2 border = min(at,1.0-at)*size;
     float edge = exp(-0.32*min(border.x,border.y));
     c = mix(c,vec3(0.91,0.96,1.0),clamp(k_frost*0.29,0.0,1.0));
     c += edge*k_edge + k_frost*(0.15*grain+0.08*crystals.x);`
  ),
  "glass-lens": sampled(
    { ior: 1.46, chromatic: 2.5, edgeWidth: 0.055, blur: 0.85, frost: 0.075 },
    `float r = length(p)*2.0;
     float mask = 1.0-smoothstep(0.98,1.0,r);
     vec2 bend = p*texel/px*mask;
     vec2 ray = at-bend*(1.0-1.0/max(1.0,k_ior))*(1.0-r*r*0.76);
     ${dispersion("ray", "p*r*r*k_chromatic*mask")}
     vec2 blurUV = texel*abs(k_blur);
     vec3 haze = texture2D(u_image,ray+blurUV).rgb + texture2D(u_image,ray-blurUV).rgb;
     float edge = exp(-abs(r-0.94)/max(abs(k_edgeWidth),0.001));
     c = mix(c,haze*0.5,0.36*mask);
     c += mask*(grain*k_frost+edge*(0.20+0.40*p.y));`
  ),
  "film-leak": filmLeak(false),
  crt: sampled(
    { screen: 0.17, cell: 3, gap: 0.2, glow: 0.29, fringe: 0.75 },
    `vec2 q = at-0.5;
     vec2 ray = at+q*dot(q,q)*k_screen;
     ${dispersion("ray", "vec2(k_fringe,0.0)")}
     vec2 grid = gl_FragCoord.xy*zoom/max(abs(k_cell),1.0);
     vec3 phase = vec3(0.0,2.0943951,4.1887902);
     vec3 triad = 0.85+0.15*cos(6.2831853*grid.x+phase);
     float sweep = 0.5+0.5*cos(6.2831853*grid.y+0.06*sin(3.0*u_time));
     float vignette = 1.0-smoothstep(0.47,0.54,max(abs(ray.x-0.5),abs(ray.y-0.5)));
     c *= vignette*(triad*(1.0-k_gap*sweep)+k_glow*sqrt(max(c,vec3(0.0))));`
  ),
  ripple: sampled(
    { amplitude: 3, scale: 52, depth: 3, highlights: 0.11, dispersion: 0.8 },
    `float r = length(p);
     float phase = r*k_scale-2.5*u_time;
     float falloff = exp(-r*abs(k_depth));
     vec2 slope = p/max(r,0.001)*cos(phase)*falloff;
     ${dispersion("at+texel*slope*k_amplitude/zoom", "slope*k_dispersion")}
     c += k_highlights*(0.6+0.4*sin(phase))*cos(phase)*falloff;`
  ),
  "streak-leak": sampled(
    { angle: 34, core: "#fff9c3", leak: "#ef4e1c", reach: 0.44, position: [0.22, 0.62], flare: 0.69 },
    `float angle = radians(k_angle);
     vec2 axis = vec2(cos(angle),sin(angle));
     vec2 offset = (at-k_position)*px*size;
     float x = dot(offset,axis);
     float y = dot(offset,vec2(-axis.y,axis.x));
     float fade = exp(-abs(x)/max(0.001,abs(k_reach)));
     vec3 light = k_core*exp(-90.0*abs(y)) + k_leak*exp(-11.0*abs(y));
     light += k_core*exp(-14.0*length(offset));
     vec3 c = src.rgb+(1.0-src.rgb)*clamp(light*k_flare*fade,0.0,1.0);`
  ),
  gummy: `
    vec2 q = vec2(p.x,p.y+0.14-0.095*sqrt(abs(p.x)*13.0));
    float d = length(q*vec2(0.89,1.07))-0.30;
    float shine = length((p-vec2(-0.17,0.21))*vec2(0.72,1.6));
    vec3 candy = mix(vec3(0.82,0.025,0.27),vec3(1.0,0.56,0.65),smoothstep(-0.28,0.16,p.y));
    candy += vec3(0.66,0.35,0.24)*exp(-28.0*abs(d+0.025)) + 0.86*exp(-shine*shine*360.0);
    vec3 c = mix(candy,vec3(0.32,0.032,0.15),smoothstep(-px,px,d));`,
  "soft-shape": `
    vec2 q = p + 0.075*sin(9.0*p.yx + vec2(1.8,-0.4));
    float d = length(q);
    vec3 candy = mix(vec3(0.98,0.41,0.29),vec3(0.96,0.80,0.97),smoothstep(-0.19,0.23,q.x+q.y));
    vec3 c = mix(candy,vec3(1.0,0.92,0.81),smoothstep(0.21,0.44,d));
    c += 0.33*exp(-12.0*length(p+vec2(0.09,-0.08))) + grain*0.026;`,
  "plastic-buttons": `
    vec2 f = fract(p*3.5+0.5)-0.5;
    vec2 tile = floor(p*3.5+0.5);
    vec2 q = abs(f)-0.28;
    float d = max(q.x,q.y)-0.115 + (length(max(q,0.0))-max(max(q.x,q.y),0.0));
    vec3 cap = mix(vec3(0.33,0.35,0.39),vec3(0.20,0.42,0.88),step(1.5,mod(tile.x+tile.y,3.0)));
    cap *= 0.87 + 0.41*f.y - 0.29*smoothstep(0.25,0.37,-f.y);
    cap += 0.34*exp(-40.0*abs(d+0.06))*smoothstep(-0.08,0.25,f.y);
    cap += 0.6*(1.0-smoothstep(0.047,0.072,length(f)));
    vec3 c = mix(cap,vec3(0.059,0.064,0.087),smoothstep(-0.025,0.02,d));`,
  "puffy-chrome": `
    vec2 q = (uv-0.5)*2.14;
    float radius = pow(dot(q*q,q*q),0.25);
    float bulge = sqrt(max(0.0,1.0-radius*radius));
    float horizon = q.y*(1.8-1.36*bulge) + 0.13*sin(3.8*q.x);
    vec3 chrome = mix(vec3(0.12,0.16,0.24),vec3(0.86,0.93,1.0),0.5+0.5*sin(7.2*horizon));
    chrome += 0.79*exp(-22.0*abs(horizon-0.09)) + 0.38*exp(-31.0*abs(radius-0.94));
    vec3 c = mix(chrome,vec3(0.09,0.105,0.15),smoothstep(0.96,1.0,radius));`,
  "title-gold": `
    float level = uv.y + 0.043*sin(p.x*4.3);
    vec3 c = mix(vec3(0.36,0.145,0.025),vec3(0.98,0.69,0.17),0.5+0.5*sin(12.6*level-1.1));
    c += vec3(0.76,0.75,0.71)*(exp(-22.0*abs(level-0.72))+0.7*exp(-35.0*abs(level-0.25)));
    c += vec3(0.71,0.52,0.18)*exp(-21.0*abs(p.x-p.y*0.41-0.12)) + grain*0.037;`,
  "ruby-gold": `
    vec2 q = p*vec2(2.8,3.5);
    vec2 f = fract(q)-0.5;
    float d = abs(f.x)+abs(f.y);
    float facet = step(f.x,f.y)*0.22 + step(f.y,-f.x)*0.25;
    float lit = 0.52+0.28*cos(7.0*d)+facet;
    vec3 ruby = vec3(0.75,0.02,0.13)*lit + vec3(0.52,0.21,0.17)*pow(facet*2.0,3.0);
    vec3 gold = mix(vec3(0.68,0.34,0.06),vec3(1.0,0.83,0.37),0.5+0.5*sin(24.0*p.y+5.4*p.x));
    vec3 c = mix(gold,ruby,smoothstep(0.016,0.053,abs(d-0.5)));`,
  "mercury-shape": `
    vec2 q = p+0.047*sin(p.yx*9.7 + u_time*0.42);
    float r = min(length(q-vec2(0.085,0.0))-0.288,length(q+vec2(0.28,0.09))-0.112);
    r = min(r,length(q-vec2(-0.18,0.27))-0.071);
    float phi = q.y*11.4 + 1.1*sin(q.x*7.0) + 4.5*exp(-13.0*abs(r));
    float highlight = 0.5+0.5*sin(phi);
    vec3 metal = vec3(0.164,0.19,0.235) + 0.75*highlight*highlight + 0.30*exp(-42.0*abs(r));
    vec3 c = mix(metal,vec3(0.043,0.046,0.057),smoothstep(-px,px,r));`,
  "auro-flow": `
    float q = 8.0*p.x + 2.6*sin(3.8*p.y + 0.38*u_time)+1.4*p.y;
    float ray = sin(q + 0.76*cos(q*1.3+p.y*2.5));
    vec3 c = mix(vec3(0.20,0.073,0.019),vec3(0.97,0.63,0.20),0.5+0.5*ray);
    c += vec3(0.99,0.84,0.61)*exp(-6.7*abs(ray-0.71)) + 0.06*grain;`,
  "auro-flow-iridescent-folds": `
    float bend = p.x + 0.67*p.y + 0.125*cos(6.4*p.y + 1.2*p.x + 0.24*u_time);
    float crease = sin(19.5*bend+0.49*sin(41.0*bend));
    vec3 silk = 0.56+0.38*cos(7.7*bend+vec3(0.0,2.1,4.2)+1.57*crease);
    vec3 c = silk*(0.67+0.36*crease)+vec3(0.84,0.57,0.53)*pow(abs(crease),9.0);`,
  "auro-bevel": `
    vec2 q = abs(uv-0.5);
    float frame = max(q.x,q.y);
    float lit = mix(1.0-uv.x,uv.y,step(q.x,q.y));
    vec3 gold = mix(vec3(0.55,0.28,0.07),vec3(1.0,0.84,0.53),0.5+0.5*cos(8.0*(uv.x-uv.y)));
    vec3 c = gold*(0.77+(lit-0.4)*smoothstep(0.386,0.407,frame));
    c += 0.28*exp(-100.0*abs(frame-0.408)) + 0.10*exp(-180.0*abs(frame-0.352));
    c += 0.048*grain;`,

  "grunge-concrete": `
    ${noise("stone", "p*vec2(10.0,6.0)")}
    ${noise("chip", "p*47.0")}
    float crack = exp(-125.0*abs(stone-0.48+chip*0.042));
    float erosion = smoothstep(0.73,0.85,chip+0.21*grain);
    vec3 c = vec3(0.35,0.36,0.34) + 0.31*(stone-0.4) + grain*0.17 + 0.12*(chip-0.5);
    c -= 0.24*crack + 0.21*erosion;`,
  "gold-cloth": `
    float fold = 13.0*p.x - 4.0*p.y + sin(5.7*p.y+2.4*p.x);
    float sheen = pow(0.5+0.5*sin(fold),3.0);
    vec2 fiber = cos(gl_FragCoord.xy*2.48+vec2(fold,fold*0.07));
    vec3 c = mix(vec3(0.28,0.13,0.028),vec3(0.89,0.54,0.095),0.5+0.5*cos(fold+0.86));
    c += vec3(0.68,0.57,0.22)*sheen + 0.048*fiber.x*fiber.y + 0.065*grain;`,
  "extruded-metal": `
    float rib = fract((p.x - 0.61*p.y)*8.2);
    float light = 0.58 + 0.27*cos(8.3*p.y + 4.6*p.x);
    float face = smoothstep(0.0,0.07,rib)-0.69*step(0.64,rib)-0.21*step(0.91,rib);
    vec3 c = vec3(0.053,0.08,0.11) + vec3(0.76,0.82,0.89)*(light*face+0.42*exp(-44.0*abs(rib-0.61)));
    c += grain*0.043;`,
  "rim-glass": `
    vec2 q = abs(uv-0.5)-0.27;
    float edge = length(max(q,0.0))+min(max(q.x,q.y),0.0)-0.18;
    float light = exp(-68.0*abs(edge));
    vec3 c = mix(vec3(0.37,0.69,1.0),vec3(0.89,0.43,0.87),0.5+0.5*sin(4.0*(p.x+p.y)));
    c += light * 0.6;
    alpha = 0.115 + 0.82*light + 0.24*exp(-35.0*abs(edge+0.046));`,
  "liquid-holo": `
    vec2 q = p+0.15*sin(6.0*p.yx+vec2(0.28,-0.36)*u_time);
    float phase = 17.5*length(q)+2.3*cos(5.0*q.y-0.4*u_time);
    vec3 c = 0.61 + 0.37*cos(phase+vec3(0.0,2.094,4.188));
    c += 0.27*pow(abs(sin(phase*1.43)),10.0) + grain*0.046;`,
  grain: sampled(
    { amount: 0.19, size: 1, tint: "#fff9ef" },
    `vec2 cell = floor(gl_FragCoord.xy*zoom/max(abs(k_size),1.0));
     float dust = fract(sin(dot(cell,vec2(17.71,61.83)))*31457.8)-0.5;
     vec3 c = src.rgb+k_tint*dust*k_amount;`
  ),
  scanlines: sampled(
    { line: 4, strength: 0.38, glow: 0.13, split: 1.2 },
    `float phase = gl_FragCoord.y*zoom*6.2831853/max(abs(k_line),1.0);
     ${dispersion("at", "vec2(k_split,0.0)")}
     float line = 0.5+0.5*cos(phase);
     c = c*(1.0-k_strength*line) + k_glow*c*c;`
  ),
  "graphite-sketch": sampled(
    { paper: "#f6efd9", graphite: "#232431", tint: "#bd8a72", lineWidth: 1.35, hatchSpacing: 5.4 },
    `vec2 dx = vec2(texel.x,0.0)*k_lineWidth/zoom;
     vec2 dy = vec2(0.0,texel.y)*k_lineWidth/zoom;
     vec3 gx = texture2D(u_image,at+dx).rgb-texture2D(u_image,at-dx).rgb;
     vec3 gy = texture2D(u_image,at+dy).rgb-texture2D(u_image,at-dy).rgb;
     float edge = sqrt(dot(gx,gx)+dot(gy,gy));
     float shade = 1.0-dot(src.rgb,luma);
     vec2 lines = gl_FragCoord.xy*zoom/max(abs(k_hatchSpacing),1.0);
     float hatch = fract(lines.y+0.68*lines.x+0.19*grain);
     float crossHatch = fract(lines.x-0.46*lines.y+0.13*grain);
     float strokes = step(hatch,shade*0.49)+step(crossHatch,max(0.0,shade-0.5)*0.65);
     vec3 base = mix(k_paper,k_tint,0.36*shade);
     vec3 c = mix(base,k_graphite,clamp(1.75*edge+0.6*strokes+shade*0.29,0.0,1.0)) + grain*0.060;`
  ),
  "brush-impasto": sampled(
    { impasto: 0.64, dry: 0.22, canvas: 0.17, ragged: 0.36, angle: 25 },
    `float angle = radians(k_angle);
     mat2 turn = mat2(cos(angle),sin(angle),-sin(angle),cos(angle));
     vec2 brush = turn*gl_FragCoord.xy*zoom;
     float ridge = 0.5+0.5*sin(1.8*brush.y+0.73*sin(0.7*brush.x));
     vec2 stepSize = vec2(8.0,3.0);
     vec2 dab = floor(brush/stepSize+grain*k_ragged);
     vec2 ray = ((dab+0.5)*stepSize*turn)*texel/zoom;
     vec2 across = vec2(sin(angle),cos(angle))*texel*1.5/zoom;
     vec3 stroke = texture2D(u_image,ray).rgb;
     vec3 high = texture2D(u_image,ray+across).rgb;
     vec3 low = texture2D(u_image,ray-across).rgb;
     float bump = 0.5*dot(high-low,luma)+0.21*(ridge-0.5);
     float weave = sin(2.8*gl_FragCoord.x)*cos(3.1*gl_FragCoord.y);
     vec3 c = mix(src.rgb,stroke,0.62) + k_impasto*bump;
     c += k_dry*max(grain-0.25,0.0) + 0.21*k_canvas*weave;`
  ),
  "submerged-type": sampled(
    { water: "#157d9c", depth: 1.6, waterline: 0.54, refraction: 3.8, ripples: 19 },
    `float wave = k_ripples*uv.x+u_time;
     float line = k_waterline+0.014*sin(wave)+0.011*sin(1.57*wave-u_time);
     float depth = line-at.y;
     float mask = smoothstep(-texel.y,texel.y,depth);
     vec2 bend = vec2(cos(0.8*wave+uv.y*27.0),sin(1.9*wave-uv.y*28.0));
     vec3 wet = texture2D(u_image,at+texel*k_refraction*bend/zoom).rgb;
     float fog = 1.0-exp(-abs(k_depth)*max(0.0,depth));
     float sheen = pow(0.5+0.5*cos(wave+3.4*bend.y+u_time),8.0);
     wet = mix(wet,k_water,0.2+0.58*fog)+0.11*sheen*(1.0-fog);
     vec3 c = mix(src.rgb,wet,mask)+0.31*exp(-abs(depth)*size.y*0.75);`
  )
};

export const shaderLibrary: Record<string, string> = Object.fromEntries(
  Object.entries(materials).map(([name, body]) => ["shaders/" + name + ".glsl", fragment(body)])
);
