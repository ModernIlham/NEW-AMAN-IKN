/**
 * Indikator kuota harus menunjuk layanan yang BENAR-BENAR melayani.
 *
 * Cacat aslinya (dilaporkan dari lapangan): chip toolbar menampilkan **0/500**
 * padahal Compresto masih menyisakan 474. Pemilihannya dulu berbunyi
 *
 *     quotas.find(q => q.available && q.limit > 0 && q.remaining > 0) || quotas[0]
 *
 * dan `available` berarti *"percobaan TERAKHIR terbukti berhasil"* — catatan
 * diagnostik di memori server yang hangus tiap kali proses restart. Setelah
 * satu deploy, layanan sehat pun kembali `available: false`, tak ada satu pun
 * yang lolos saringan, dan `|| quotas[0]` menjatuhkannya ke Tinify yang
 * kuotanya nol.
 */
import { URUTAN, URUTAN_PDF, entriAktif, keteranganSiklus, layakPakai, ringkasAktif, sebabTampil, sisaKuota, tanggalSingkat } from "./kompresiAktif";

const entri = (service, x = {}) => ({
  service, name: service, terpasang: true, limit: 500, used: 0, remaining: 500, ...x,
});
const pillow = (x = {}) => entri("pillow", { name: "Lokal (Pillow)", limit: -1, remaining: -1, ...x });

// Data persis seperti pada layar pemilik.
const LAPANGAN = [
  entri("tinify", { name: "Tinify (TinyPNG)", used: 500, remaining: 0, available: true }),
  entri("compresto", { name: "Compresto", used: 26, remaining: 474, available: false }),
  entri("uploadcare", { name: "Uploadcare", terpasang: false, limit: 1000, remaining: 1000, available: false }),
  pillow(),
];

describe("keadaan lapangan — 0/500 padahal Compresto masih 474", () => {
  test("cara LAMA memang memilih Tinify yang kosong", () => {
    // Merekam cacatnya supaya perbaikannya terbukti bukan kebetulan.
    const lama = LAPANGAN.find((q) => q.available && q.limit > 0 && q.remaining > 0) || LAPANGAN[0];
    expect(lama.service).toBe("tinify");
    expect(lama.remaining).toBe(0);
  });

  test("kini beralih ke Compresto", () => {
    expect(entriAktif(LAPANGAN).service).toBe("compresto");
  });

  test("angka yang tampil ikut layanan aktif, bukan Tinify", () => {
    expect(ringkasAktif(LAPANGAN).teks).toBe("474");
  });

  test("nama layanan aktif ikut dibawa untuk label", () => {
    expect(ringkasAktif(LAPANGAN).nama).toBe("Compresto");
  });

  test("available palsu tidak menggugurkan giliran", () => {
    expect(LAPANGAN[1].available).toBe(false);
    expect(layakPakai(LAPANGAN[1])).toBe(true);
  });
});

describe("berjenjang Tinify → Compresto → Uploadcare → Pillow", () => {
  const rantai = (habis = []) => [
    entri("tinify", habis.includes("tinify") ? { used: 500, remaining: 0 } : {}),
    entri("compresto", habis.includes("compresto") ? { used: 500, remaining: 0 } : {}),
    entri("uploadcare", { limit: 1000, remaining: habis.includes("uploadcare") ? 0 : 1000,
                          used: habis.includes("uploadcare") ? 1000 : 0 }),
    pillow(),
  ];

  test.each([
    [[], "tinify"],
    [["tinify"], "compresto"],
    [["tinify", "compresto"], "uploadcare"],
    [["tinify", "compresto", "uploadcare"], "pillow"],
  ])("habis %p → aktif %s", (habis, harap) => {
    expect(entriAktif(rantai(habis)).service).toBe(harap);
  });

  test("semua kuota habis TIDAK berarti gagal — Pillow mengambil alih", () => {
    const r = ringkasAktif(rantai(["tinify", "compresto", "uploadcare"]));
    expect(r.entri.service).toBe("pillow");
    expect(r.takTerbatas).toBe(true);
    expect(r.teks).toBe("∞");
    // Persen 0 → chip tak dicat merah. Merah di sini berbohong: kompresi tetap
    // berjalan, hanya lokal.
    expect(r.persen).toBe(0);
  });

  test("urutan daftar masukan tidak menentukan", () => {
    expect(entriAktif(rantai().slice().reverse()).service).toBe("tinify");
  });

  test("URUTAN sama persis dengan rantai server", () => {
    expect(URUTAN).toEqual(["tinify", "compresto", "uploadcare", "pillow"]);
  });
});

describe("jawaban server diutamakan", () => {
  test("memakai `aktif` dari payload", () => {
    expect(entriAktif(LAPANGAN, "uploadcare").service).toBe("uploadcare");
  });

  test("`aktif` yang menunjuk layanan tak dikenal diabaikan", () => {
    expect(entriAktif(LAPANGAN, "layanan_hantu").service).toBe("compresto");
  });

  test("`aktif` kosong → hitung sendiri", () => {
    expect(entriAktif(LAPANGAN, "").service).toBe("compresto");
  });
});

describe("syarat giliran", () => {
  test.each(["sementara", "tidak_tersedia", "kuota"])("Tinify %s tidak dipilih dari counter lama", (status) => {
    const gagal = entri("tinify", { status, used: 100, remaining: 400, alasan: "Belum dapat dipastikan" });
    expect(layakPakai(gagal)).toBe(false);
    expect(sebabTampil(gagal)).toBe("Belum dapat dipastikan");
    expect(entriAktif([gagal, pillow()]).service).toBe("pillow");
  });
  test("kunci belum dipasang → dilewati", () => {
    expect(layakPakai(entri("compresto", { terpasang: false }))).toBe(false);
  });

  test("kuota habis → dilewati", () => {
    expect(layakPakai(entri("tinify", { remaining: 0 }))).toBe(false);
  });

  test("ditahan penyedia (429) → dilewati walau sisa masih ada", () => {
    // Layar pemilik: Compresto 1/500 "dipakai" sambil menolak 429.
    const ditahan = entri("compresto", { used: 499, remaining: 1, status: "sementara",
      ditahan_sampai: "2026-11-26T08:00:00+00:00", alasan: "Batas laju penyedia" });
    const uploadcare = entri("uploadcare", { limit: 1000, used: 66, remaining: 934 });
    expect(layakPakai(ditahan)).toBe(false);
    expect(entriAktif([ditahan, uploadcare, pillow()]).service).toBe("uploadcare");
  });

  test("tak terbatas → selalu layak", () => {
    expect(layakPakai(pillow())).toBe(true);
  });

  test("`terpasang` hilang (payload lama) dianggap belum siap", () => {
    expect(layakPakai({ service: "tinify", limit: 500, remaining: 500 })).toBe(false);
  });
});

describe("sisaKuota", () => {
  test("memakai remaining bila ada", () => {
    expect(sisaKuota({ limit: 500, used: 10, remaining: 474 })).toBe(474);
  });

  test("dihitung dari limit - used bila remaining hilang", () => {
    expect(sisaKuota({ limit: 500, used: 480 })).toBe(20);
  });

  test("limit negatif = tak terbatas", () => {
    expect(sisaKuota({ limit: -1 })).toBe(-1);
  });

  test("remaining 0 tetap 0, bukan jatuh ke perhitungan cadangan", () => {
    // `remaining || limit - used` akan membuat layanan yang HABIS tampak
    // masih punya sisa — persis jenis kekeliruan yang dijaga di sini.
    expect(sisaKuota({ limit: 500, used: 500, remaining: 0 })).toBe(0);
  });

  test("nilai kacau → 0 (bukan NaN yang lolos perbandingan)", () => {
    expect(sisaKuota({ limit: "banyak", remaining: "entah" })).toBe(0);
    expect(layakPakai({ terpasang: true, limit: "banyak", remaining: "entah" })).toBe(false);
  });
});

describe("tepian", () => {
  test("daftar kosong tidak meledak", () => {
    expect(entriAktif([])).toBeNull();
    expect(entriAktif(null)).toBeNull();
    expect(ringkasAktif(null).teks).toBe("—");
  });

  test("entri null di dalam daftar diabaikan", () => {
    expect(entriAktif([null, entri("compresto")]).service).toBe("compresto");
  });

  test("persen dihitung dari layanan aktif, bukan gabungan semua", () => {
    // Gabungan: (500+26+0)/(500+500+1000) ≈ 26% → hijau, padahal tangki yang
    // dipakai (Compresto) baru 5% terpakai. Angka gabungan tak berarti apa-apa.
    expect(Math.round(ringkasAktif(LAPANGAN).persen)).toBe(5);
  });
});

describe("rantai PDF diperlakukan sama", () => {
  const pdf = (habis = false, terpasang = true) => [
    { service: "ilovepdf", name: "iLovePDF", terpasang, limit: 250,
      used: habis ? 250 : 0, remaining: habis ? 0 : 250 },
    { service: "pypdf", name: "Lokal (pypdf)", terpasang: true,
      limit: -1, used: 0, remaining: -1 },
  ];

  test("URUTAN_PDF sama dengan rantai server", () => {
    expect(URUTAN_PDF).toEqual(["ilovepdf", "pypdf"]);
  });

  test("pengolah lokal PDF tak terbatas → ∞, bukan 0/0", () => {
    // Cacat yang dilaporkan dari layar: baris pengolah lokal tampil "0/0",
    // terbaca seolah jaring terakhirnya habis — padahal justru itulah yang
    // TAK PERNAH habis.
    const r = ringkasAktif(pdf(true), "pypdf");
    expect(r.takTerbatas).toBe(true);
    expect(r.teks).toBe("∞");
  });

  test("lokal PDF selalu layak walau iLovePDF habis", () => {
    expect(layakPakai(pdf(true)[1])).toBe(true);
  });

  test("iLovePDF tanpa kunci dilewati", () => {
    expect(layakPakai(pdf(false, false)[0])).toBe(false);
  });
});

describe("sebab hanya tampil bila bisa ditindaklanjuti", () => {
  test("layanan GAGAL menampilkan sebabnya", () => {
    expect(sebabTampil({ status: "gagal", alasan: "Kunci API ditolak (tidak sah)" }))
      .toBe("Kunci API ditolak (tidak sah)");
  });

  test("kunci belum dipasang menampilkan sebabnya", () => {
    expect(sebabTampil({ terpasang: false, alasan: "Kunci API belum dipasang di .env server" }))
      .toBe("Kunci API belum dipasang di .env server");
  });

  test("BELUM DICOBA diam — inilah yang membuat panel penuh paragraf", () => {
    // Keluhan pemilik: "perbaiki tampilan pop up seperti design dulu yang
    // simple". Dua paragraf tiga baris ini muncul untuk keadaan yang bukan
    // masalah dan hilang sendiri setelah satu unggahan.
    expect(sebabTampil({
      status: "belum_dicoba", terpasang: true,
      alasan: "Kunci terpasang, tetapi layanan belum pernah dipanggil sejak server terakhir dijalankan — unggah satu foto untuk mengujinya",
    })).toBe("");
  });

  test("layanan sehat diam", () => {
    expect(sebabTampil({ status: "berhasil", terpasang: true, alasan: "" })).toBe("");
  });

  test("entri tanpa alasan diam walau gagal", () => {
    expect(sebabTampil({ status: "gagal", terpasang: true })).toBe("");
  });

  test("masukan hampa tidak meledak", () => {
    expect(sebabTampil(null)).toBe("");
    expect(sebabTampil(undefined)).toBe("");
  });
});

describe("keterangan siklus — angka bisa dicocokkan dengan billing penyedia", () => {
  const uc = { service: "uploadcare", terpasang: true, limit: 1000, satuan: "operasi",
               reset_berikut: "2026-12-23" };

  test("menyebut satuan dan tanggal reset", () => {
    expect(keteranganSiklus(uc)).toBe("operasi · reset 23 Des 2026");
  });

  test("tanpa satuan tetap menyebut reset", () => {
    expect(keteranganSiklus({ ...uc, satuan: undefined })).toBe("reset 23 Des 2026");
  });

  test("diam untuk layanan tanpa siklus, tak berkuota, atau belum dipasang", () => {
    expect(keteranganSiklus({ ...uc, reset_berikut: undefined })).toBe("");
    expect(keteranganSiklus({ ...uc, limit: -1 })).toBe("");
    expect(keteranganSiklus({ ...uc, terpasang: false })).toBe("");
  });

  test("tanggal tak sah tak menghasilkan teks rusak", () => {
    expect(tanggalSingkat("bukan-tanggal")).toBe("");
    expect(tanggalSingkat("2026-13-01")).toBe("");
  });
});

describe("beberapa kunci Tinify — berikutnya hanya bila sebelumnya habis", () => {
  const t = (service, sisa, status = "ok") => ({
    service, terpasang: true, limit: 500, used: 500 - sisa, remaining: sisa, status });
  const kuota = [
    { service: "pillow", terpasang: true, limit: -1, remaining: -1 },
    t("tinify_3", 500), t("tinify", 0, "kuota"), t("tinify_2", 500),
    { service: "compresto", terpasang: true, limit: 500, used: 0, remaining: 500 },
  ];

  test("kunci ke-2 dipakai saat kunci ke-1 habis, sebelum Compresto", () => {
    expect(entriAktif(kuota).service).toBe("tinify_2");
  });

  test("status kuota/sementara pada kunci tambahan juga dilewati", () => {
    const k = kuota.map((q) => (q.service === "tinify_2" ? { ...q, status: "sementara" } : q));
    expect(entriAktif(k).service).toBe("tinify_3");
  });
});
