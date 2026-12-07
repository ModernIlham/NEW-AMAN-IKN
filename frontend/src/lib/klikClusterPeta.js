import L from "leaflet";

/** Ketukan terakhir tetap membuka cluster meski animasi zoom belum berakhir. */
export function pasangKlikClusterMaks(layer, map) {
  let menunggu = null;
  const zoomMaks = () => map.getZoom() >= map.getMaxZoom();
  layer.on("clusterclick", event => {
    if (!zoomMaks()) return;
    // Klik latar peta melipat cluster. Ketukan pada cluster sendiri
    // hanya boleh ditangani oleh cluster.
    L.DomEvent.stopPropagation(event);
    if (layer._inZoomAnimation) menunggu = event.layer;
    else event.layer.spiderfy();
  });
  layer.on("animationend", () => {
    if (layer._inZoomAnimation) return;
    const target = menunggu;
    menunggu = null;
    if (zoomMaks() && target?.getElement()?.isConnected) target.spiderfy();
  });
  layer.on("remove", () => { menunggu = null; });
  return layer;
}
