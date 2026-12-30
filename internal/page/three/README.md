# 3D scene

`scene3d.src.js` draws the 3D view of the page with
[Three.js](https://threejs.org/), as `createScene`. It only turns plain numbers
into meshes and lights, and the page's other scripts give it those, so that
their tests run with Node alone:

- `arena.js` has the shape of the field, ramps, walls, goals and stands, where
  spectators and floodlights are, and the boost pads.
- `effects.js` has the boost smoke, the trail of a fast ball, and sparks.
- `scene.js` has the car shape, the qualities, and the camera and projection
  functions that the name tags also use.

The page loads each script as it is, so the source is bundled into
`../scene3d.js`. Build it after changing the source, and commit both:

```sh
npm install
npm run build
```

`build.mjs` writes addresses in the bundle's strings so that the page still looks
like it loads nothing, and keeps lines of shaders from looking like names of the
page to its tests.
