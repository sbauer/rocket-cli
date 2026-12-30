# Three.js scene (prototype)

`scene3d.src.js` draws the 3D view with [Three.js](https://threejs.org/). It
replaces `createScene` from `scene.js` with the same interface, so the cameras,
name tags, scoreboard and video page stay as they are. Add `?classic` to the
page's address to see the old scene.

It keeps the classic car shape from `carMesh`, and adds lighting from an environment map, tone mapping, bloom, sharper shadows
that follow the camera, a stadium with a crowd that cheers after goals, glowing
walls and goals, boost pads, cars with wheels that turn, boost smoke, a trail
behind a fast ball, and sparks for goals and demolitions.

Build `../scene3d.js` after changing it:

```sh
npm install
npm run build
```

The bundle is about 590 KB, and the page still loads nothing from the network.
