// @voxelkloud/react — React bindings over @voxelkloud/view.
//
// Deliberately thin. Everything below these two exports knows nothing about
// React, so a Vue or vanilla host reuses the same viewer rather than a second
// implementation of it.

export { PointCloudViewer } from "./PointCloudViewer.js";
export type { PointCloudViewerProps } from "./PointCloudViewer.js";

export { usePointCloud, usePointClouds } from "./use-point-cloud.js";
export type {
  PointCloudStatus,
  PointCloudsStatus,
  UsePointCloudOptions,
} from "./use-point-cloud.js";

declare const __VERSION__: string;
/** This package's version, written in by the build. */
export const VOXELKLOUD_REACT_VERSION: string =
  typeof __VERSION__ === "undefined" ? "0.0.0-dev" : __VERSION__;
