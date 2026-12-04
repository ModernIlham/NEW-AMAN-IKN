import React from "react";
import { Skeleton } from "../ui/skeleton";

// ============================================================================
// LIST LOADING SKELETON
// Dipakai pada pemuatan awal, di atas hasil lama saat filter berubah,
// dan di tepi daftar saat memuat halaman tambahan.
// ============================================================================

const GalleryCardSkeleton = () => (
  <div className="rounded-xl border border-border overflow-hidden">
    <Skeleton className="w-full aspect-[16/10] rounded-none" />
    <div className="p-2 space-y-1.5">
      <Skeleton className="h-3 w-[80%]" />
      <Skeleton className="h-3 w-[55%]" />
      <Skeleton className="h-3 w-[40%]" />
    </div>
    <div className="flex items-center justify-around border-t border-border px-2 py-1.5">
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="h-3.5 w-3.5 rounded" />
      ))}
    </div>
  </div>
);

const ListLoadingSkeleton = ({
  rows = 6, message = "Memuat data aset...", variant = "list", overlay = false, testId = "list-loading-skeleton",
}) => (
  <div
    className={`${overlay ? "absolute inset-0 z-10" : ""} bg-background rounded-lg p-2 overflow-hidden`}
    data-testid={testId}
  >
    <div role="status" className="px-2 py-2 text-xs text-muted-foreground">{message}</div>
    {variant === "gallery" ? (
      <div aria-hidden="true" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2 sm:gap-3">
        {Array.from({ length: rows }).map((_, i) => (
          <GalleryCardSkeleton key={i} />
        ))}
      </div>
    ) : (
      <div aria-hidden="true" className="space-y-2">
        <Skeleton className="hidden h-8 w-full lg:block" />
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-start gap-3 px-2 py-2 border-b border-border lg:items-center lg:border-0 lg:py-0">
            <Skeleton className="h-16 w-16 rounded-lg shrink-0 lg:h-9 lg:w-9" />
            <div className="flex-1 space-y-2 min-w-0 lg:space-y-1.5">
              <Skeleton className="h-4 w-[60%] lg:h-3" />
              <Skeleton className="h-3 w-[35%]" />
              <Skeleton className="h-3 w-[80%] lg:hidden" />
              <Skeleton className="h-3 w-[45%] lg:hidden" />
            </div>
            <Skeleton className="h-5 w-16 rounded-full hidden sm:block" />
            <Skeleton className="h-5 w-12 rounded-full hidden lg:block" />
          </div>
        ))}
      </div>
    )}
  </div>
);

export default ListLoadingSkeleton;
