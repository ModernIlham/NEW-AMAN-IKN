import React, { memo, useRef, useEffect } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useJangkarDaftarAset } from "@/hooks/usePosisiDaftarAset";
import ListLoadingSkeleton from "./ListLoadingSkeleton";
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
  loadingPage = null,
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
    getItemKey: (index) => assets[index]?.id ?? "load-more",
  });
  useJangkarDaftarAset({ daftarkan: daftarkanGulir, nama: "mobile", assets, virtualizer, onVisibleAssets, tinggiDinamis: true });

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
    if (loadingPage) return;
    const firstVisible = virtualItems.find(item => item.end > (scrollRef.current?.scrollTop || 0));
    if (onLoadPrev && hasPrev && firstVisible?.index <= 1) { onLoadPrev(); return; }
    if (!onLoadMore || !hasMore) return;
    const last = virtualItems[virtualItems.length - 1];
    if (last && last.index >= assets.length) onLoadMore();
  }, [virtualItems, onLoadMore, onLoadPrev, hasPrev, hasMore, loadingPage, assets.length]);

  return (
    <div
      ref={scrollRef}
      className="asset-card-scroll overflow-y-auto overflow-x-hidden overscroll-contain h-[calc(100dvh-140px)] sm:h-[calc(100dvh-280px)]"
      style={{ contain: "layout style" }}
      data-testid="mobile-cards-scroll"
    >
      <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
        {loadingPage === "prev" && (
          <div className="absolute inset-x-0 top-0 z-10">
            <ListLoadingSkeleton rows={1} message="Memuat data sebelumnya..." testId="load-prev-skeleton" />
          </div>
        )}
        {/* Posisi virtual hanya untuk awal blok. Kartu di dalam blok mengikuti
            tinggi konten masing-masing saat ResizeObserver memperbarui ukuran. */}
        <div
          className="absolute inset-x-0 top-0"
          style={{ transform: `translateY(${virtualItems[0]?.start ?? 0}px)` }}
        >
          {virtualItems.map((vItem) => {
            // Baris sentinel: indikator memuat / ringkasan jumlah
            if (vItem.index === assets.length) {
              return (
                <div
                  key={vItem.key}
                  ref={virtualizer.measureElement}
                  data-index={vItem.index}
                  className={loadingPage === "next" ? undefined : "py-4"}
                >
                  {loadingPage === "next" && (
                    <ListLoadingSkeleton rows={1} compact message="Memuat data lanjutan..." testId="load-more-skeleton" />
                  )}
                  {loadingPage !== "next" && hasMore && assets.length > 0 && (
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
                key={vItem.key}
                data-scroll-asset-id={asset.id}
                ref={virtualizer.measureElement}
                data-index={vItem.index}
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
    </div>
  );
});
VirtualizedMobileCards.displayName = "VirtualizedMobileCards";

export default VirtualizedMobileCards;
