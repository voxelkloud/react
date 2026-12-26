# @voxelkloud/react

React bindings for [voxelkloud](../../README.md).

```sh
npm install @voxelkloud/react three
```

```tsx
import { PointCloudViewer } from "@voxelkloud/react";

<PointCloudViewer
  url="https://example.com/clouds/autzen/"
  style={{ position: "absolute", inset: 0 }}
  lod={{ targetScreenError: 1.0, pointBudget: 3_000_000 }}
  onStats={(s) => console.log(s.frameMs, s.visiblePoints)}
/>;
```

The URL may point at the directory or at `metadata.json`. Pass an array to open
several clouds in one scene, framed together.

## Formats

Potree works out of the box. COPC, EPT, 3D Tiles and single files (LAZ, E57, PLY,
PCD, XYZ) are separate packages, so an app does not bundle a codec it never
uses. Register the ones you want once, before the first render:

```ts
import { formats } from "@voxelkloud/loader";
import { copcFormat } from "@voxelkloud/format-copc";

formats.register(copcFormat);
```

## What is live

`lod`, `quality` and the `edl` numbers move the running viewer. `colorMode`,
`material`, `controls` and `sinkMode` rebuild it and keep the camera where it
was. All of them are compared by value, so an inline object is fine. `onError`
reports a cloud that failed to load as well as a renderer that failed to start.

Deliberately thin. Everything below these exports is
[@voxelkloud/view](../view/README.md), which knows nothing about React — this
package owns only the canvas element, the effect lifecycle, and turning props
into idempotent setter calls. Callbacks ride refs, so an inline arrow does not
rebuild the renderer, and the quality knobs are setters rather than remounts.

`usePointCloud` (and `usePointClouds`, for a list) is the loader half on its own,
for inspecting a cloud before rendering it. The hierarchy arrives a page at a
time, as something asks for it; pass `expandAll: true` for the finished tree.
The hook owns the tree and disposes it on unmount.

## Capturing the canvas

A still picture is not redrawn, so call `view.renderFrame()` right before
`toDataURL()` or `drawImage()`, in the same task. Without it the capture can come
out black, WebGL 2 included. After changing something the view only draws, such
as a model you animate in its scene, call `view.invalidate()`.

MIT.
