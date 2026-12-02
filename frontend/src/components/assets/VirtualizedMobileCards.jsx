import React, { memo, useRef, useEffect } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useJangkarDaftarAset } from "@/hooks/usePosisiDaftarAset";
import { Loader2 } from "lucide-react";
import AssetMobileCard from "./AssetMobileCard";

// ============================================================================
// MOBILE INFINITE SCROLL CARDS — kini BENAR-BENAR tervirtualisasi.
// Sebelumnya semua kartu hasil infinite-scroll dirender sekaligus (500 aset =
// 500 kartu di DOM) sehingga HP low-end tersendat. useVirtualizer hanya
// merender kartu yang terlihat (+overscan); tinggi kartu diukur dinamis
// (measureElement) karena teks nama/lokasi bisa membungkus beda-beda.
// ============================================================================
const VirtualizedMobileCards = memo(({
  daftarkanGulir,
  onVisibleAssets,
  onLoadPrev,
  hasPrev = false,
  assets,
  editId,
  onEdit,
  onDelete,
  onOpenKartu,
  onViewAudit,
  onPrintCard,
  onOpenPhoto,
  onOpenMap,
  onLoadMore,
  isLoadingMore = false,
  hasMore = true,
  totalItems = 0,
  rowLocks = {},
  currentSessionId,
  syncStatuses = {},
  onRetrySync,
  onDismissSync,
  selectedAssets,
  onToggleSelect
}) => {
  // Own scroll container (mirrors AssetGalleryView) so "Barang Serupa" and the
  // panels above settle at the top when scrolling down, instead of the whole
  // list scrolling away with the page.
  const scrollRef = useRef(null);

  const virtualizer = useVirtualizer({
    count: assets.length + 1, // +1 baris sentinel load-more / ringkasan
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (index === assets.length ? 64 : 120),
    overscan: 6,
    // Kunci ukuran terukur ke IDENTITAS aset (bukan indeks slot) supaya tinggi
    // baris tak "tertukar" antar-aset saat daftar berubah (mis. setelah filter).
    getItemKey: (index) => assets[index]?.id ?? `row-${index}`,
  });
  useJangkarDaftarAset({ daftarkan: daftarkanGulir, nama: "mobile", assets, virtualizer, onVisibleAssets, tinggiDinamis: true });

  // Re-measure HANYA saat LEBAR container berubah (rotasi HP / resize), BUKAN
  // tiap `assets` berubah. Sebelumnya `virtualizer.measure()` dipanggil blanket
  // pada tiap perubahan data — itu me-RESET seluruh cache tinggi baris ke
  // estimasi, lalu ResizeObserver per-baris menyusun ulang satu per satu; di
  // jendela race itu sebagian baris memakai posisi translateY berbasis estimasi
  // usang → TUMPANG TINDIH sebagian (paling terasa di HP saat refresh). Dengan
  // getItemKey ber-identitas + measureElement per-baris, perubahan data sudah
  // ditangani otomatis tanpa reset paksa (praktik resmi @tanstack/react-virtual).
  const lastWidthRef = useRef(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    lastWidthRef.current = el.clientWidth;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (w && w !== lastWidthRef.current) {
        lastWidthRef.current = w;
        virtualizer.measure(); // reflow massal hanya saat lebar benar-benar berubah
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [virtualizer]);

  // Jaga aset terseleksi (yang sedang diedit) selalu terlihat: saat editId
  // berubah (mis. auto-lanjut setelah simpan), gulir kartunya ke tengah layar.
  // Hanya saat editId benar-benar berubah agar tak melawan gulir manual /
  // load-more. scrollToIndex self-correct untuk tinggi terukur (measureElement).
  const lastScrolledEditId = useRef(null);
  useEffect(() => {
    if (!editId || editId === lastScrolledEditId.current) return;
    const index = assets.findIndex((a) => a.id === editId);
    if (index < 0) return;
    lastScrolledEditId.current = editId;
    virtualizer.scrollToIndex(index, { align: "center" });
  }, [editId, assets, virtualizer]);

  // Muat halaman berikutnya saat baris sentinel masuk viewport virtual —
  // menggantikan IntersectionObserver (elemen sentinel kini absolut/virtual).
  const virtualItems = virtualizer.getVirtualItems();
  useEffect(() => {
    if (isLoadingMore) return;
    const firstVisible = virtualItems.find(item => item.end > (scrollRef.current?.scrollTop || 0));
    if (onLoadPrev && hasPrev && firstVisible?.index <= 1) { onLoadPrev(); return; }
    if (!onLoadMore || !hasMore) return;
    const last = virtualItems[virtualItems.length - 1];
    if (last && last.index >= assets.length) onLoadMore();
  }, [virtualItems, onLoadMore, onLoadPrev, hasPrev, hasMore, isLoadingMore, assets.length]);

  return (
    <div
      ref={scrollRef}
      className="overflow-y-auto overflow-x-hidden h-[calc(100dvh-140px)] sm:h-[calc(100dvh-280px)]"
      style={{ contain: "layout style" }}
      data-testid="mobile-cards-scroll"
    >
      <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
        {virtualItems.map((vItem) => {
          // Baris sentinel: indikator memuat / ringkasan jumlah
          if (vItem.index === assets.length) {
            return (
              <div
                key="load-more"
                ref={virtualizer.measureElement}
                data-index={vItem.index}
                style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vItem.start}px)` }}
                className="py-4"
              >
                {isLoadingMore && (
                  <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Memuat data lanjutan...</span>
                  </div>
                )}
                {!isLoadingMore && hasMore && assets.length > 0 && (
                  <div className="text-center text-xs text-muted-foreground">
                    Scroll ke bawah untuk memuat lebih banyak
                  </div>
                )}
                {!hasMore && assets.length > 0 && (
                  <div className="text-center py-2">
                    <span className="text-xs text-muted-foreground bg-muted px-3 py-1 rounded-full">
                      Menampilkan {assets.length} dari {totalItems} aset
                    </span>
                  </div>
                )}
              </div>
            );
          }
          const asset = assets[vItem.index];
          if (!asset) return null;
          const lock = rowLocks[asset.id];
          const isLockedByOther = lock && lock.session_id !== currentSessionId;
          return (
            <div
              key={asset.id}
              data-scroll-asset-id={asset.id}
              ref={virtualizer.measureElement}
              data-index={vItem.index}
              style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vItem.start}px)` }}
            >
              <AssetMobileCard
                asset={asset}
                editId={editId}
                onEdit={isLockedByOther ? undefined : onEdit}
                onDelete={isLockedByOther ? undefined : onDelete}
                onOpenKartu={onOpenKartu}
                onViewAudit={onViewAudit}
                onPrintCard={onPrintCard}
                onOpenPhoto={onOpenPhoto}
                onOpenMap={onOpenMap}
                lockedBy={isLockedByOther ? lock.user_name : null}
                syncStatus={syncStatuses[asset.id]}
                onRetrySync={onRetrySync}
                onDismissSync={onDismissSync}
                selected={selectedAssets?.has(asset.id)}
                onToggleSelect={onToggleSelect ? () => onToggleSelect(asset.id) : undefined}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
});
VirtualizedMobileCards.displayName = "VirtualizedMobileCards";

export default VirtualizedMobileCards;
