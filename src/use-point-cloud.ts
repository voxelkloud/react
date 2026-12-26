// UNPINNED. These bindings used to force `format: "potree-v2"` because the
// renderer decoded node payloads through that driver and nothing else would
// have worked. `PointReader` removed that constraint, so the URL now decides:
// whichever driver the application registered and the URL matches.
import type {
  NodeDecompress,
  PointCloudSourceBase,
  PointCloudTreeBase,
  PointReaderFactory,
} from "@voxelkloud/core";
import { loadPointClouds } from "@voxelkloud/loader";
import type { LoadedPointCloud } from "@voxelkloud/loader";
import { useEffect, useMemo, useRef, useState } from "react";

/** What the loader is doing right now. */
export type PointCloudStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly stage: "manifest" | "hierarchy" }
  | {
      readonly kind: "ready";
      readonly source: PointCloudSourceBase;
      readonly hierarchy: PointCloudTreeBase;
      /** Opens a reader for this cloud's node payloads. Pass it to `addCloud`. */
      readonly openPoints: PointReaderFactory;
    }
  | { readonly kind: "error"; readonly error: unknown };

export interface UsePointCloudOptions {
  /**
   * Walk the WHOLE hierarchy before reporting ready. Default `false`.
   *
   * The viewer asks for the pages the camera reaches, so this is for a caller
   * that wants the finished tree in hand — a node count, a full traversal. On a
   * large COPC, EPT or 3D Tiles set it is hundreds of requests before the first
   * point is drawn.
   */
  readonly expandAll?: boolean;
  /**
   * A whole-payload decompressor, needed for a BROTLI Potree cloud or a
   * zstandard EPT one because no browser exposes either codec to JS. Ignored by
   * a driver that needs none.
   *
   * ```ts
   * const { brotliDecompress } = await import("@voxelkloud/format-potree/brotli");
   * ```
   */
  readonly decompress?: NodeDecompress;
  /**
   * A GPS-time window per URL, `[start, end]` in the file's own time units.
   *
   * A cloud with a window loads as the points
   * inside it — see `LoadSourceOptions.timeWindow` — and a URL without one
   * loads whole. Part of what is loaded, so changing it loads again.
   */
  readonly timeWindows?: Readonly<Record<string, readonly [number, number]>>;
}

/**
 * Load a point cloud's manifest and hierarchy.
 *
 * Separate from the viewer component so a caller can inspect the source before
 * rendering it — attribute list, point count, bounds, `source.warnings` — or
 * drive a non-React renderer with the same data. The component below is a thin
 * wrapper over this plus `@voxelkloud/view`.
 *
 * Cancels cleanly: a URL change or an unmount aborts whatever is in flight and
 * the stale result is discarded rather than committed to state. The tree belongs
 * to this hook and is disposed with it, so do not keep it past the component.
 */
export function usePointCloud(
  url: string | undefined,
  options: UsePointCloudOptions = {},
): PointCloudStatus {
  const all = usePointClouds(url === undefined ? [] : [url], options);
  return useMemo(() => {
    if (all.kind !== "ready") return all;
    const cloud = all.clouds[0];
    return cloud === undefined ? { kind: "idle" } : { kind: "ready", ...cloud };
  }, [all]);
}

/** What the loader is doing for a SET of clouds. */
export type PointCloudsStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly stage: "manifest" | "hierarchy" }
  | {
      readonly kind: "ready";
      /** One entry per URL, in the order given. */
      readonly clouds: readonly {
        readonly source: PointCloudSourceBase;
        readonly hierarchy: PointCloudTreeBase;
        readonly openPoints: PointReaderFactory;
      }[];
    }
  | { readonly kind: "error"; readonly error: unknown };

/**
 * Load SEVERAL clouds, and report ready only when all of them are.
 *
 * All or nothing on purpose. A view that added clouds as each one landed would
 * frame itself on the first to arrive and then jump when a neighbouring tile
 * showed up behind the camera — and with survey tiles, "first to arrive" is
 * whichever the CDN felt like, so the opening shot would differ between
 * reloads. One barrier costs the slowest manifest and buys a stable first frame.
 *
 * The URLs are joined into the effect key rather than compared by identity, so
 * a caller may pass a fresh array literal every render without re-loading.
 */
export function usePointClouds(
  urls: readonly string[],
  options: UsePointCloudOptions = {},
): PointCloudsStatus {
  const [status, setStatus] = useState<PointCloudsStatus>({ kind: "idle" });
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const key = urls.join("\n");
  // By value, like the URLs: a fresh object literal per render must not reload,
  // and a changed window must.
  const windowsKey = JSON.stringify(
    urls.map((u) => options.timeWindows?.[u] ?? null),
  );

  useEffect(() => {
    const list = key === "" ? [] : key.split("\n");
    // Uma lista VAZIA é uma cena pronta sem nuvens, e não "ainda nada": é o
    // que abre um modelo (uma prancha convertida, um IFC) sozinho — o motor
    // nasce, a cena existe, e quem chamou põe lá o que tem. Ficar em `idle`
    // deixava o visualizador à espera de uma nuvem que nunca ia chegar.
    if (list.length === 0) {
      setStatus({ kind: "ready", clouds: [] });
      return;
    }
    let cancelled = false;
    let loaded: readonly LoadedPointCloud[] = [];
    const controller = new AbortController();
    const { decompress, expandAll, timeWindows } = optionsRef.current;

    setStatus({ kind: "loading", stage: "manifest" });
    loadPointClouds(list, {
      signal: controller.signal,
      onOpened: () => {
        if (!cancelled) setStatus({ kind: "loading", stage: "hierarchy" });
      },
      ...(expandAll !== undefined ? { expandAll } : {}),
      ...(timeWindows !== undefined ? { timeWindows } : {}),
      ...(decompress !== undefined ? { points: { decompress } } : {}),
    }).then(
      (clouds) => {
        if (cancelled) {
          for (const c of clouds) c.tree.dispose();
          return;
        }
        loaded = clouds;
        setStatus({
          kind: "ready",
          clouds: clouds.map((c) => ({
            source: c.source,
            hierarchy: c.tree,
            openPoints: c.openPoints,
          })),
        });
      },
      (error: unknown) => {
        if (!cancelled) setStatus({ kind: "error", error });
      },
    );

    return () => {
      cancelled = true;
      controller.abort();
      for (const c of loaded) c.tree.dispose();
    };
  }, [key, windowsKey]);

  return status;
}
