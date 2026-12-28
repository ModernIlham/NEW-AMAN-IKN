import React, { useEffect, useMemo, useState, useCallback } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  BadgeCheck, CircleAlert, Clock, FileDown, FileSignature, Loader2, PenTool,
  ShieldCheck, Users,
} from "lucide-react";
import SignatureCapture from "@/components/ttd/SignatureCapture";
import AturPosisiTtd from "@/components/ttd/AturPosisiTtd";
import { teksSisaWaktu, warnaSisaWaktu, sudahKedaluwarsa } from "@/lib/sisaWaktu";
import { teksIdentitasTtd } from "@/lib/identitasTtd";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

/**
 * TtdPublikPage — halaman PUBLIK (tanpa login) untuk dua alur:
 *  - /ttd/:id?token=...        → penanda tangan tamu menandatangani via link
 *  - /ttd/verifikasi/:id       → verifikasi keabsahan e-sign (dibuka dari QR)
 *
 * Dirender langsung dari App.js SEBELUM gate auth (pathname /ttd/...), jadi
 * link yang dibagikan bekerja untuk siapa pun tanpa akun.
 */

function fmtWaktu(iso) {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleString("id-ID", {
      day: "2-digit", month: "long", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  } catch { return iso; }
}

function StatusPill({ status }) {
  const map = {
    ditandatangani: { cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400", label: "Terverifikasi", Icon: BadgeCheck },
    terverifikasi: { cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400", label: "Terverifikasi", Icon: BadgeCheck },
    menunggu_validasi: { cls: "bg-violet-500/15 text-violet-700 dark:text-violet-300", label: "Menunggu validasi", Icon: ShieldCheck },
    aktif: { cls: "bg-blue-500/15 text-blue-600 dark:text-blue-400", label: "Giliran menandatangani", Icon: PenTool },
    menunggu: { cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400", label: "Menunggu giliran", Icon: Clock },
  };
  const m = map[status] || { cls: "bg-muted text-muted-foreground", label: status || "-", Icon: Clock };
  const I = m.Icon;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${m.cls}`}>
      <I className="w-3 h-3" />{m.label}
    </span>
  );
}

function Cangkang({ children }) {
  return (
    <div className="min-h-screen bg-background text-foreground flex items-start sm:items-center justify-center p-3 sm:p-6">
      <div className="w-full max-w-xl md:max-w-2xl">
        <div className="flex items-center gap-2.5 mb-4 justify-center">
          <span className="w-9 h-9 rounded-xl bg-teal-700 flex items-center justify-center">
            <FileSignature className="w-5 h-5 text-white" />
          </span>
          <div className="text-left">
            <p className="font-extrabold text-base leading-tight">AMAN — Tanda Tangan Elektronik</p>
            <p className="text-[11px] text-muted-foreground leading-tight">Aplikasi Manajemen Aset &amp; BMN</p>
          </div>
        </div>
        {children}
        <p className="text-center text-[11px] text-muted-foreground mt-4">
          Dokumen ditandatangani secara elektronik — tercatat dengan jejak audit &amp; kode verifikasi.
        </p>
      </div>
    </div>
  );
}

function Kartu({ children }) {
  return (
    <div className="rounded-2xl border border-border bg-card shadow-sm p-4 sm:p-5 space-y-4">
      {children}
    </div>
  );
}

// ── Alur verifikasi (QR) ────────────────────────────────────────────────────
function Verifikasi({ id }) {
  const [data, setData] = useState(null);
  const [galat, setGalat] = useState("");
  useEffect(() => {
    axios.get(`${API}/ttd/verifikasi/${id}`)
      .then((r) => setData(r.data))
      .catch((e) => setGalat(e?.response?.data?.detail || "Dokumen tidak ditemukan"));
  }, [id]);

  if (galat) {
    return (
      <Kartu>
        <div className="text-center py-6 space-y-2">
          <CircleAlert className="w-10 h-10 text-red-500 mx-auto" />
          <p className="font-bold">Verifikasi gagal</p>
          <p className="text-sm text-muted-foreground">{galat}</p>
        </div>
      </Kartu>
    );
  }
  if (!data) {
    return <Kartu><div className="py-10 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div></Kartu>;
  }
  const dibatalkan = !!data.dibatalkan || data.status === "batal";
  const selesai = data.status === "selesai";
  return (
    <Kartu>
      {dibatalkan && (
        <div className="mb-3 rounded-xl border-2 border-red-500 bg-red-500/10 p-3 text-center" data-testid="verif-dibatalkan">
          <p className="font-extrabold text-red-600 dark:text-red-400 flex items-center justify-center gap-1.5">
            <CircleAlert className="w-5 h-5" />DOKUMEN DIBATALKAN
          </p>
          <p className="text-[11px] text-red-600/90 dark:text-red-400/90 mt-0.5 leading-relaxed">
            Permintaan tanda tangan ini telah dibatalkan — tanda tangan elektronik yang tercantum <b>tidak berlaku</b>.
          </p>
        </div>
      )}
      <div className="text-center space-y-1.5">
        {dibatalkan
          ? <CircleAlert className="w-12 h-12 mx-auto text-red-500" />
          : <ShieldCheck className={`w-12 h-12 mx-auto ${selesai ? "text-emerald-500" : "text-amber-500"}`} />}
        <div className="flex items-center justify-center gap-2">
          <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[10px] font-bold">
            {data.label_jenis || "Dokumen"}
          </span>
          <p className="font-extrabold text-lg" data-testid="verif-judul">{data.judul_tampil || data.judul}</p>
        </div>
        <p className="text-xs text-muted-foreground">
          Dibuat {fmtWaktu(data.dibuat)} · Status:{" "}
          <b className={dibatalkan ? "text-red-600 dark:text-red-400" : (selesai ? "text-emerald-600" : "text-amber-600")}>
            {dibatalkan ? "DIBATALKAN" : (selesai ? "SUDAH DIVALIDASI" : (data.status || "-").replaceAll("_", " ").toUpperCase())}
          </b>
        </p>
      </div>
      <div className="space-y-2">
        <p className="text-xs font-bold text-muted-foreground flex items-center gap-1.5">
          <Users className="w-3.5 h-3.5" />Penanda tangan
        </p>
        {(data.penanda_tangan || []).map((s, i) => (
          <div key={i} className="flex items-center justify-between gap-2 rounded-xl border border-border p-2.5">
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{s.nama}</p>
              <p className="text-[11px] text-muted-foreground truncate">
                {s.jabatan || "-"}{teksIdentitasTtd(s) ? ` · ${teksIdentitasTtd(s)}` : ""}
                {s.signed_at ? ` · ${fmtWaktu(s.signed_at)}` : ""}
              </p>
            </div>
            <StatusPill status={s.status} />
          </div>
        ))}
      </div>
      {/* Unduhan dokumen ber-TTD: muncul HANYA setelah semua pihak meneken
          DAN penerbit menempatkan QR verifikasi. Saat masih menunggu QR,
          alasannya dinyatakan terus terang — bukan tombol yang hilang
          tanpa penjelasan. */}
      {data.dapat_unduh && (
        <div className="mt-3">
          <Button className="w-full h-11 text-sm" data-testid="verif-unduh-ttd"
            onClick={() => window.open(`${API}/ttd/verifikasi/${id}/dokumen-ttd`, "_blank", "noopener")}>
            <FileDown className="w-4 h-4 mr-1.5" />Unduh Dokumen ber-Tanda Tangan
          </Button>
        </div>
      )}
      {!data.dapat_unduh && data.menunggu_qr && (
        <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-700 dark:text-amber-300"
          data-testid="verif-menunggu-qr">
          Semua pihak sudah menandatangani. Dokumen ber-tanda tangan dapat
          diunduh setelah penerbit menempatkan kode QR verifikasi pada dokumen.
        </div>
      )}
      {!data.dapat_unduh && data.menunggu_validasi && (
        <div className="mt-3 rounded-xl border border-violet-500/40 bg-violet-500/10 p-2.5 text-[11px] text-violet-700 dark:text-violet-300"
          data-testid="verif-menunggu-validasi">
          Semua pembubuhan sudah masuk, tetapi dokumen belum final. Operator/admin
          satker sedang memeriksa kesesuaian posisi, jumlah, dan dokumennya.
        </div>
      )}
      <p className="text-[11px] text-muted-foreground leading-relaxed border-t border-border pt-3 mt-3">{data.catatan}</p>
    </Kartu>
  );
}

// ── Alur tanda tangan (link dibagikan) ──────────────────────────────────────
function TandaTangan({ id, token }) {
  const [info, setInfo] = useState(null);
  const [galat, setGalat] = useState("");        // galat token/permintaan (final)
  const [koneksi, setKoneksi] = useState(false); // galat JARINGAN (bisa coba lagi)
  const [kirim, setKirim] = useState(false);
  const [sukses, setSukses] = useState(false);
  // Alur 2 langkah bila ada dokumen: tangkap ttd → ATUR POSISI di dokumen.
  const [pngSiap, setPngSiap] = useState(null);
  const [deklarasiTanpaArea, setDeklarasiTanpaArea] = useState(false);
  const [catatanDeklarasi, setCatatanDeklarasi] = useState("");
  const drafKey = `ttd-draf-${id}-${(token || "").slice(-12)}`;

  const muat = useCallback(() => {
    setKoneksi(false);
    axios.get(`${API}/ttd/tandatangan/${id}`, { params: { token }, timeout: 20000 })
      .then((r) => {
        setInfo(r.data);
        // Perangkat lain sudah meneken? Batalkan langkah posisi yang basi.
        if (["menunggu_validasi", "terverifikasi", "ditandatangani"]
          .includes(r.data?.penanda_tangan?.status)) setPngSiap(null);
      })
      .catch((e) => {
        if (!e?.response) {
          // Offline/DNS/timeout ≠ link mati — JANGAN dorong pengguna minta
          // terbit ulang (itu justru mematikan link yang masih valid).
          setKoneksi(true);
          return;
        }
        setGalat(e?.response?.data?.detail || "Link tidak valid / kedaluwarsa");
      });
  }, [id, token]);
  useEffect(() => { muat(); }, [muat]);

  const kirimTtd = useCallback(async (png, posisi, posisiLain) => {
    setKirim(true);
    try {
      // QR verifikasi TIDAK lagi diatur di sini — letaknya ditentukan SEKALI
      // oleh pemilik dokumen saat mengunduh hasil akhir (mandat pemilik).
      await axios.post(`${API}/ttd/tandatangan/${id}/kirim`,
        { png_base64: png, posisi: posisi || null,
          posisi_lain: posisiLain || [],
          deklarasi_tanpa_area: deklarasiTanpaArea,
          catatan_deklarasi: deklarasiTanpaArea ? catatanDeklarasi.trim() : "" },
        { params: { token }, timeout: 60000 });
      setSukses(true);
      setPngSiap(null);
      setDeklarasiTanpaArea(false);
      setCatatanDeklarasi("");
      // Muat ulang status: bila tanda tangan ini yang MELENGKAPI (mode paralel,
      // siapa pun terakhir), layar sukses langsung menampilkan tombol unduh /
      // keterangan menunggu QR — tanpa perlu buka ulang tautan.
      muat();
      try { sessionStorage.removeItem(drafKey); } catch { /* noop */ }
      toast.success("Pembubuhan dikirim dan menunggu validasi operator/admin satker");
    } catch (e) {
      if (e?.response?.status === 409) {
        // Bisa jadi submit SEBELUMNYA sudah tercatat tetapi responsnya hilang
        // di jaringan — muat ulang status agar halaman menunjukkan keadaan
        // sebenarnya, bukan galat menyesatkan.
        toast.info("Memeriksa ulang status tanda tangan…");
        muat();
      } else if (!e?.response) {
        toast.error("Koneksi terputus saat mengirim — tanda tangan Anda MASIH ADA, coba kirim lagi");
      } else {
        toast.error(e?.response?.data?.detail || "Gagal mengirim tanda tangan");
      }
    } finally {
      setKirim(false);
    }
  }, [id, token, muat, drafKey, deklarasiTanpaArea, catatanDeklarasi]);

  // Jangan biarkan tab tertutup diam-diam saat ttd sudah digambar tapi belum
  // terkirim (langkah atur posisi).
  useEffect(() => {
    if (!pngSiap || sukses) return;
    const tahan = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", tahan);
    return () => window.removeEventListener("beforeunload", tahan);
  }, [pngSiap, sukses]);

  if (galat) {
    return (
      <Kartu>
        <div className="text-center py-6 space-y-2">
          <CircleAlert className="w-10 h-10 text-red-500 mx-auto" />
          <p className="font-bold">Link tidak dapat dibuka</p>
          <p className="text-sm text-muted-foreground" data-testid="ttd-galat">{galat}</p>
          <p className="text-[11px] text-muted-foreground">
            Minta link baru kepada pembuat dokumen bila link kedaluwarsa (masa berlaku 14 hari).
          </p>
        </div>
      </Kartu>
    );
  }
  if (koneksi) {
    return (
      <Kartu>
        <div className="text-center py-6 space-y-3">
          <CircleAlert className="w-10 h-10 text-amber-500 mx-auto" />
          <p className="font-bold">Koneksi bermasalah</p>
          <p className="text-sm text-muted-foreground">
            Halaman tidak dapat dimuat — periksa jaringan Anda. Link Anda kemungkinan besar MASIH BERLAKU.
          </p>
          <Button variant="outline" size="sm" className="h-9 text-xs" onClick={muat} data-testid="ttd-coba-lagi">
            Coba lagi
          </Button>
        </div>
      </Kartu>
    );
  }
  if (!info) {
    return <Kartu><div className="py-10 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div></Kartu>;
  }
  if (sukses) {
    return (
      <Kartu>
        <div className="text-center py-6 space-y-2.5">
          <BadgeCheck className="w-14 h-14 text-emerald-500 mx-auto" />
          <p className="font-extrabold text-lg" data-testid="ttd-sukses">Terima kasih, {info.penanda_tangan?.nama}!</p>
          <p className="text-sm text-muted-foreground">
            Pembubuhan Anda untuk <b>{info.judul_tampil || info.judul}</b> sudah tercatat
            dan <b>menunggu pemeriksaan operator/admin satker</b>. Dokumen belum dinyatakan final.
          </p>
          {/* Unduhan hasil akhir untuk penanda tangan — hanya bila semua sudah
              meneken DAN QR sudah ditempatkan penerbit. */}
          {info.siap_diunduh && (
            <Button size="sm" className="h-10 text-xs" data-testid="ttd-unduh-hasil"
              onClick={() => window.open(
                `${API}/ttd/tandatangan/${id}/dokumen-ttd?token=${encodeURIComponent(token)}`,
                "_blank", "noopener")}>
              <FileDown className="w-3.5 h-3.5 mr-1.5" />Unduh Dokumen ber-Tanda Tangan
            </Button>
          )}
          <Button variant="outline" size="sm" className="h-9 text-xs"
            onClick={() => { window.location.href = `/ttd/verifikasi/${id}`; }}>
            <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />Lihat status dokumen
          </Button>
        </div>
      </Kartu>
    );
  }

  const sg = info.penanda_tangan || {};
  const bisaAturPosisi = info.ada_dokumen && (info.jumlah_halaman || 0) >= 1;

  // Langkah 2: atur letak & ukuran pembubuhan pada dokumen.
  if (pngSiap) {
    return (
      <Kartu>
        <div className="space-y-1">
          <p className="text-[11px] font-bold text-blue-600 dark:text-blue-400 uppercase tracking-wide">Atur pembubuhan</p>
          <p className="font-extrabold text-base sm:text-lg leading-snug flex items-center gap-2">
            <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[9px]">
              {info.label_jenis || "Dokumen"}
            </span>
            {info.judul_tampil || info.judul}
          </p>
        </div>
        {info.halaman_sptj && (
          <p className="rounded-lg bg-muted p-3 text-sm">
            Tanda tangani Surat Pernyataan Tanggung Jawab Anda di halaman {info.halaman_sptj}.
          </p>
        )}
        {info.halaman_bast_unit && !info.halaman_sptj && !info.sppbmn?.untuk_kpb && (
          <p className="rounded-lg bg-muted p-3 text-sm">
            Tanda tangani BAST unit kerja di halaman {info.halaman_bast_unit}.
          </p>
        )}
        {info.sppbmn && !info.halaman_sptj && (!info.halaman_bast_unit || info.sppbmn.untuk_kpb) && (
          <p className="rounded-lg bg-muted p-3 text-sm" data-testid="ttd-sppbmn">
            {info.sppbmn.untuk_kpb
              ? `Tanda tangani BAST di halaman ${info.sppbmn.bast} dan SPPBMN di halaman ${info.sppbmn.akhir}.`
              : `Tempatkan tanda tangan Anda sebelum halaman ${info.sppbmn.awal}. SPPBMN hanya ditandatangani KPB.`}
          </p>
        )}
        <AturPosisiTtd
          jenis="ttd"
          bangunUrlHalaman={(hal, c) =>
            `${API}/ttd/tandatangan/${id}/dokumen/halaman/${hal}?token=${encodeURIComponent(token)}&c=${c}`}
          jumlahHalaman={info.jumlah_halaman || 1}
          pngTtd={pngSiap}
          mengirim={kirim}
          onBatal={() => setPngSiap(null)}
          banyak
          /* Deklarasi pemilik dokumen: berapa tempat yang harus diteken orang
             ini. Tanpa diteruskan ke sini, layar tak punya ukuran "lengkap"
             dan tombol Bubuhkan kembali bisa ditekan saat masih kurang. */
          wajib={sg.jumlah_ttd || 1}
          izinkanDeklarasiKurang={!info.sppbmn?.untuk_kpb && (sg.jumlah_ttd || 1) > 1}
          deklarasiKurang={deklarasiTanpaArea}
          onDeklarasiKurang={(v) => {
            setDeklarasiTanpaArea(v);
            if (!v) setCatatanDeklarasi("");
          }}
          onKirim={(posisi, posisiLain) => kirimTtd(pngSiap, posisi, posisiLain)}
        />
        {deklarasiTanpaArea && (
          <div className="rounded-lg border border-violet-500/30 bg-violet-500/5 p-2.5"
            data-testid="ttd-catatan-deklarasi-wrap">
            <label className="text-[11px] font-semibold text-violet-800 dark:text-violet-200">
              Catatan untuk validator (opsional)
            </label>
            <textarea rows={2} value={catatanDeklarasi}
              onChange={(e) => setCatatanDeklarasi(e.target.value)}
              placeholder="Contoh: blok TTD saya hanya ditemukan di halaman 4"
              className="mt-1 w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs resize-y" />
          </div>
        )}
      </Kartu>
    );
  }

  return (
    <Kartu>
      <div className="space-y-1">
        <p className="text-[11px] font-bold text-blue-600 dark:text-blue-400 uppercase tracking-wide">Permintaan tanda tangan</p>
        <div className="flex items-center gap-2">
          <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[9px] font-bold">
            {info.label_jenis || "Dokumen"}
          </span>
          <p className="font-extrabold text-base sm:text-lg leading-snug" data-testid="ttd-judul">
            {info.judul_tampil || info.judul}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          Mode {info.mode === "berurutan" ? "berurutan (sesuai giliran)" : "paralel"} · Status dokumen: {info.status_dokumen}
        </p>
        {/* Sisa waktu tautan — angkanya dari SERVER (jam perangkat bisa
            meleset; "kedaluwarsa" palsu membuat orang berhenti meneken
            dokumen yang masih sah). */}
        {teksSisaWaktu(info) && (
          <p className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-bold ${warnaSisaWaktu(info)}`}
            data-testid="ttd-sisa-waktu">
            <Clock className="w-3 h-3" />
            {sudahKedaluwarsa(info)
              ? "Tautan kedaluwarsa — minta tautan baru ke penerbit"
              : `Berlaku ${teksSisaWaktu(info)}`}
          </p>
        )}
      </div>
      <div className="rounded-xl border border-border p-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-bold truncate" title={sg.nama}>{sg.nama}</p>
          <p className="text-[11px] sm:text-xs text-muted-foreground truncate" title={`${sg.jabatan || ""}${teksIdentitasTtd(sg) ? ` · ${teksIdentitasTtd(sg)}` : ""}`}>
            {sg.jabatan || "Penanda tangan"}{teksIdentitasTtd(sg) ? ` · ${teksIdentitasTtd(sg)}` : ""}
          </p>
        </div>
        <StatusPill status={sg.status} />
      </div>
      {info.ada_dokumen && (
        <Button variant="outline" size="sm" className="h-auto py-2 text-xs w-full whitespace-normal"
          onClick={() => window.open(`${API}/ttd/tandatangan/${id}/dokumen?token=${encodeURIComponent(token)}`, "_blank", "noopener")}
          data-testid="ttd-lihat-dokumen">
          <ShieldCheck className="w-3.5 h-3.5 mr-1.5 flex-shrink-0" />
          <span className="text-left break-words min-w-0">Baca dokumen yang akan ditandatangani{info.dok_nama ? ` — ${info.dok_nama}` : ""}</span>
        </Button>
      )}
      {info.boleh_ttd ? (
        <>
          <p className="text-xs text-muted-foreground">
            Bubuhkan tanda tangan Anda di bawah — <b>gambar langsung</b> di layar (sentuh/mouse)
            atau <b>unggah foto</b> tanda tangan di kertas (background otomatis dihapus).
            {bisaAturPosisi ? " Setelah itu Anda dapat MENGATUR LETAK & UKURAN tanda tangan di dokumen." : ""}
          </p>
          <SignatureCapture
            onSave={(png) => { if (bisaAturPosisi) setPngSiap(png); else kirimTtd(png, null); }}
            saving={kirim}
            tokenQuery={token}
            drafKey={drafKey}
            labelSimpan={bisaAturPosisi ? "Lanjut Atur Posisi" : "Simpan Tanda Tangan"}
          />
        </>
      ) : (
        <>
          <div className="rounded-xl bg-muted p-3 text-sm text-muted-foreground flex items-start gap-2">
            <Clock className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span>{info.alasan || "Belum dapat menandatangani saat ini."}</span>
          </div>
          {/* Jalan keluar dari layar buntu. Sebelumnya keadaan ini hanya
              memberi tahu "Anda sudah menandatangani" lalu berhenti — penanda
              tangan tak punya cara melihat apakah rekannya sudah meneken,
              apalagi mengambil hasil akhirnya. Halaman verifikasi memuat
              progres seluruh pihak dan tersedia di SEMUA status, jadi tombol
              ini pun tak disembunyikan. */}
          {info.siap_diunduh && (
            <Button size="sm" className="h-10 text-xs w-full" data-testid="ttd-unduh-hasil-terkunci"
              onClick={() => window.open(
                `${API}/ttd/tandatangan/${id}/dokumen-ttd?token=${encodeURIComponent(token)}`,
                "_blank", "noopener")}>
              <FileDown className="w-3.5 h-3.5 mr-1.5" />Unduh Dokumen ber-Tanda Tangan
            </Button>
          )}
          <Button variant="outline" size="sm" className="h-9 text-xs w-full"
            data-testid="ttd-lihat-status"
            onClick={() => { window.location.href = `/ttd/verifikasi/${id}`; }}>
            <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
            Lihat progres &amp; unduh dokumen
          </Button>
          {info.menunggu_qr && (
            <p className="text-[11px] text-muted-foreground text-center">
              Semua pihak sudah meneken. Dokumen final dapat diunduh setelah
              penerbit menempatkan kode QR verifikasi.
            </p>
          )}
        </>
      )}
    </Kartu>
  );
}

export default function TtdPublikPage() {
  const { mode, id, token } = useMemo(() => {
    const path = window.location.pathname;
    const verif = path.match(/^\/ttd\/verifikasi\/([\w-]+)/);
    if (verif) return { mode: "verifikasi", id: verif[1], token: "" };
    const sign = path.match(/^\/ttd\/([\w-]+)/);
    const q = new URLSearchParams(window.location.search);
    return { mode: "sign", id: sign ? sign[1] : "", token: q.get("token") || "" };
  }, []);

  if (!id) {
    return (
      <Cangkang>
        <Kartu>
          <div className="text-center py-6 space-y-2">
            <CircleAlert className="w-10 h-10 text-red-500 mx-auto" />
            <p className="font-bold">Alamat tidak dikenali</p>
            <p className="text-sm text-muted-foreground">Periksa kembali link yang Anda terima.</p>
          </div>
        </Kartu>
      </Cangkang>
    );
  }
  return (
    <Cangkang>
      {mode === "verifikasi" ? <Verifikasi id={id} /> : <TandaTangan id={id} token={token} />}
    </Cangkang>
  );
}
