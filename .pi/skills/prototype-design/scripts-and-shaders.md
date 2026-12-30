# Drawing scripts and shaders

## Choose a technique

Use native rectangles, ellipses, paths, masks and paints for small editable details. A scale with many related marks benefits from a script. A shader can give a broad surface variation in light. Keep type and interactive targets separate. For photographic detail use [generation](generate.md).

A transparent tint over a photograph can preserve text contrast. A mesh gradient can follow changes in object curvature. A hard silhouette and one well-placed shadow often describe the form more clearly than several translucent effects. Preserve quiet reading areas. Consult `design_help({topic:"paints,mesh_gradient,script,shader"})` for examples.

## Example — an exposure scale

The length of each subdivision follows its interval. One input resizes the pattern. Put the actual value labels on a separate layer.

```js
WriteAsset(
  "scripts/exposure.js",
  `return Array.from({length:formicand.input.steps+1},(_,i)=>({
  type:"rectangle", name:"Stop "+i,
  x:i*(formicand.width-2)/formicand.input.steps, y:0, width:2,
  height:i%4===0?formicand.height:formicand.height/2,
  fill:"#163A30"
}))`
);
const exposure = Insert(page, {
  name: "Exposure scale",
  type: "script",
  scriptUri: "scripts/exposure.js",
  width: 322,
  height: 24,
  inputs: { steps: 16 }
});
Print(ReadAsset("scripts/exposure.js"));
```

Use `Update(exposure,{inputs:{steps:24}})` to regenerate. `EditAsset("scripts/exposure.js",[{find:"formicand.height/2",replace:"formicand.height/3"}])` edits all uses of the file. Inspect the neighbouring instances. Use `ConvertToLayers(exposure)` where individual marks need independent edits.

## Built-in drawing scripts

Copy a recipe once into the design. Give each instance a fixed size and its own `inputs`. The local file can be edited and the result detached. Use actual values for data displays. Defaults illustrate a sample.

```js
WriteAsset("scripts/chart.js", ReadAsset("formicand://scripts/chart.js"));
const trend = Insert(page, {
  type: "script",
  name: "Departures",
  width: 480,
  height: 245,
  scriptUri: "scripts/chart.js",
  inputs: {
    series1: [21, 16, 32],
    series2: [13, 19, 20],
    label1: "East",
    label2: "West",
    xLabels: "Jan,Feb,Mar"
  }
});
```

Choose a file under `formicand://scripts/` and use the same name under `scripts/`.

- `contours.js` draws terrain. Set `lines, color, stroke, relief, detail, seed`. Keep the seed to reuse a landscape.
- `dot-field.js` controls density with `spacing, maxSize, color`. Use `focusX, focusY` from 0 to 1, `falloff` for decay and `jitter` from 0 to 1.
- `flow-field.js` takes `particles, steps, noiseScale, lineWidth, color1, color2, color3, color4, bgColor`. Try `noiseScale:0.01` and `bgColor:"transparent"`.
- `circle-text.js` repeats `text` on rings. Set `fontFamily, fontSize, color, circles, ringGap`.
- `circular-visualizer.js` takes `bars, radius, maxHeight, colorStart, colorEnd, glow`. Use pixel lengths and a boolean glow.
- `digital-spectrum.js` draws simulated levels. Set `bands, intensity, peakHold`. Try `intensity:0.8, peakHold:true`.
- `chart.js` draws equal-length arrays or CSV. Add `color1, color2` to the example above.
- `candlestick.js` uses `candles:[[12,21,10,18,50],[18,19,14,15,40]]` in open, high, low, close and optional volume order. Set `bullColor, bearColor, showVolume` and a zero-based `activeCandle`.

## Time and light

Write one WebGL 1 fragment `main`, avoiding loops, macros and helper functions. Use `u_resolution` for size, `u_time` for elapsed seconds and `u_mouse` for pointer position. Bind other colours or numbers through named uniforms. Make the first frame compositionally complete. An animated reflection can suggest the surface of a record, while its static frame must also work in an export.

## Built-in materials

Copy a local variation with `WriteAsset("shaders/paper.glsl",ReadAsset("formicand://shaders/paper.glsl"))`. Then set `fill:{type:"shader",url:"shaders/paper.glsl",uniforms:{scale:1.2,tint:"#FFE6BA"}}`. Omit tint to keep the original colours. Use up to four `uniform sampler2D` inputs. Sample upright pixels with `texture2D(u_image,gl_FragCoord.xy/u_resolution)`.

Use the same path with another name before `.glsl`. The following materials sample `u_image`.

- For duotone, halftone, dither, film-leak-image or fluted-glass, set `uniforms:{u_image:"./photo.png"}` on the fill. Use `"formicand:object"` to read earlier paints, including an image cropped to the shape.
- For liquid-glass through streak-leak below, use `uniforms:{u_image:"formicand:background"}` on a shape above the subject. Only earlier layers on the same board contribute.
- For grain through submerged-type, use `effect:{type:"shader",url:"shaders/grain.glsl"}`. Its `u_image` defaults to `"formicand:object"` and includes child layers. Effects run in order.

- Light and colour — color-field, aurora, cobalt-glow, speed-streaks, thermal, earth, geo-pattern, oval-stagger, silk, electric-aurora, heated-shapes.
- Material and print — paper, linen, plaster, brushed-metal, print-dots, fine-grid, duotone, halftone, dither.
- Glass and reflections — film-leak-image, fluted-glass, liquid-glass, soft-cap-glass, ribbed-glass, frost, glass-lens, film-leak, crt, ripple, streak-leak.
- Relief and metallic surfaces — gummy, soft-shape, plastic-buttons, puffy-chrome, title-gold, ruby-gold, mercury-shape, auro-flow, auro-flow-iridescent-folds, auro-bevel, grunge-concrete, gold-cloth, extruded-metal, rim-glass, liquid-holo.
- Texture and type — grain, scanlines, graphite-sketch (set `u_graphite` for the stroke colour), brush-impasto, submerged-type.

Check the saved result at two sizes. Verify the first and last tick, repeated spacing, frame-zero legibility and the live surface in preview. Remove effects that obscure the subject at the intended size.
