import React, { memo, useState, useCallback, useRef, useEffect, useMemo, useId, startTransition } from "react";
import { createPortal } from "react-dom";
import {
  Plus, X, Camera, Trash2, Check, ChevronDown, Search,
  Package, Briefcase, ShieldCheck, Settings, Tag, Save, Loader2, ClipboardList,
  Info, ChevronRight, BookOpen, Wrench, ArrowRight, HelpCircle, MapPin, LocateFixed,
  ChevronLeft, CloudOff, Upload, Eye, UserRound, AlertTriangle, History, IdCard,
} from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "../ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { DocumentChecklist } from "./DocumentChecklist";
import { InputTanggal } from "@/components/ui/input-tanggal";
import { buildAssetPatch, buildEditFormData, dasarGabungPatch, emptyAssetForm } from "../../lib/assetFormData";
import { isNonKontrak } from "../../lib/jenisDokumenPengadaan";
import { ASSET_FIELD_REGISTRY } from "../../lib/assetFields";
import { bangunChecklist, rekomendasiKelengkapan } from "@/lib/kelengkapanBmn";
import InventoryFieldSheet, { PENGGUNA_MELEKAT_OPTIONS, PENGGUNA_NAME_LABELS, OPERASIONAL_JENIS_OPTIONS, CONDITION_OPTIONS, SUB_KLASIFIKASI_OPTIONS, TEMUAN_PENCATATAN_OPTIONS } from "./InventoryFieldSheet";
import FullCameraSheet from "./FullCameraSheet";
import PhotoPreview from "./PhotoPreview";
import ConfirmPhotoDelete from "./ConfirmPhotoDelete";
import KonfirmasiKeluarForm from "./KonfirmasiKeluarForm";
import StripStatusForm from "./StripStatusForm";
import {
  kunciDraf, ringkasPerubahan, teksPerubahan, sidikForm, bangunRekamanDraf,
  pulihkanDrafEdit, pulihkanDrafBaru, simpanDraf, muatDraf, hapusDraf, labelField,
  keluarOtomatisSesiIni, setKeluarOtomatisSesiIni,
} from "../../lib/drafAset";
import PhotoInputTiles from "./PhotoInputTiles";
import { sumberFotoItem } from "../../lib/fotoAset";
import KartuTapDialog from "../pegawai/KartuTapDialog";
import { useBackGuard } from "../../hooks/useBackGuard";
import { toast } from "sonner";
import axios from "axios";
import { getApiError } from "../../lib/utils";
import { authMediaUrl } from "../../lib/mediaUrl";
import { acquireAccuratePosition } from "../../lib/geolocation";
import { lebihAkurat } from "../../lib/gpsAkurasi";
import { bolehSalinKoordinat } from "../../lib/salinKonteks";
import { buatSesiAset, fotoNyasar } from "../../lib/sesiAset";
import { simpanGpsTerakhir, ambilGpsTerakhir } from "../../lib/gpsCache";
import {
  susunPohonUnit, unitDalamLingkup, fieldEselon, unitDariField,
} from "../../lib/pohonUnit";
import PemilihUnitOrganisasi from "./PemilihUnitOrganisasi";
import { fieldLevel, labelLevel, levelAkar, levelRingkas } from "../../lib/eselonSatker";
import { keIndeksFinal } from "../../lib/indeksFotoLuring";
import { gabungMediaChecklist } from "../../lib/mediaChecklist";
import { compressImageFile, compressDataUrl, generateThumbnailFromDataUrl, dataUrlBytes, galatFotoAset } from "../../lib/imageCompression";
import { reserveDummyNup as reserveDummyNupLib } from "../../lib/dummyNup";
import { KODE_BARANG_BAWAAN } from "../../lib/cariKategori";
import { statusInventarisasiOtomatis, autoInventarisasiEnabled } from "../../lib/inventoryStatus";
import { terapkanHeaderSatker } from "../../lib/satkerAktif";
import { keteranganPsp } from "../../lib/tandaPsp";
import { normalisasiKoordinat, keteranganLokasiDenah } from "../../lib/koordinatAset";
import MarkerPinEditor from "./MarkerPinEditor";
import { bacaMarkerPin } from "../../lib/markerPin";
import MarkerRambuEditor from "./MarkerRambuEditor";
import { pasanganMasihSama } from "../../lib/layanan-pasangan-rambu";
import { usePasanganRambu } from "../../hooks/use-pasangan-rambu";
import { isDrafPasanganValid, perubahanPasangan, susunanBersama } from "../../lib/pasangan-rambu";
import { bacaMarkerRambu, enkodeRambu, kodeRambuTidakBersuar, konfigurasiRambu, MAKS_JSON_RAMBU, nilaiDesainPinAset } from "../../lib/markerRambu";
import MarkerDesignIcon from "./MarkerDesignIcon";
import { STATUS_COLORS } from "../../lib/warnaAset";
import { UKURAN_STIKER } from "../../lib/stikerAset";
import PengadaanKontrakFields from "./PengadaanKontrakFields";
import IkonKelompok from "../pegawai/IkonKelompok";
import PilihKelompok from "../pegawai/PilihKelompok";
import CariOrangLuar from "../pegawai/CariOrangLuar";
import useKelompokOrang from "../../hooks/useKelompokOrang";

// ============================================================================
// INVENTORY CLASSIFICATION INFO DATA (SE 17/SE/M/2024)
// ============================================================================
const KLASIFIKASI_INFO = {
  "Kesalahan Pencatatan": {
    icon: "📝",
    maksud: "BMN yang tidak ditemukan karena adanya kesalahan dalam proses pencatatan/administrasi, BUKAN karena BMN tersebut hilang secara fisik.",
    penanganan: "Lakukan koreksi data pada aplikasi SIMAK-BMN sesuai jenis kesalahan yang ditemukan. Buat Surat Pernyataan Koreksi Pencatatan.",
  },
  "Tidak Ditemukan Lainnya": {
    icon: "🔍",
    maksud: "BMN yang secara fisik memang tidak dapat ditemukan atau tidak dapat diidentifikasi keberadaannya, bukan karena kesalahan pencatatan.",
    penanganan: "Lakukan penelusuran mendalam. Jika tetap tidak ditemukan, siapkan Berita Acara dan SPTJM untuk proses penghapusan BMN.",
  }
};

const BERLEBIH_SENGKETA_INFO = {
  "Berlebih": {
    icon: "📦",
    color: "purple",
    maksud: "BMN yang ditemukan secara fisik saat inventarisasi tetapi tidak tercatat dalam Daftar BMN/SIMAK-BMN, atau tercatat tidak sesuai golongan/kodefikasi, atau melebihi Standar Barang dan Standar Kebutuhan (SBSK).",
    contoh: [
      "BMN tidak tercatat dalam SIMAK-BMN (ditemukan di gudang tanpa catatan)",
      "BMN dari satker lain yang dipindahkan tanpa proses administrasi formal",
      "Barang dari hibah/sumbangan yang belum dicatatkan",
      "Jumlah barang fisik lebih banyak dari catatan pembukuan"
    ],
    penanganan: "Catat dalam Kertas Kerja Inventarisasi dengan nilai wajar. Input ke SIMAK-BMN sebagai temuan berlebih. Verifikasi asal-usul perolehan BMN.",
    tindak_lanjut: [
      "Jika sah: Daftarkan ke dalam Daftar BMN",
      "Jika dari satker lain: Proses serah terima resmi",
      "Jika melebihi SBSK: Pemindahtanganan (jual/hibah/tukar menukar)",
      "Laporkan ke KPKNL/DJKN untuk penertiban"
    ]
  },
  "Sengketa": {
    icon: "⚖️",
    color: "rose",
    maksud: "BMN yang sedang dalam perselisihan hukum mengenai status kepemilikan, penguasaan, atau keberadaannya, biasanya melibatkan pihak ketiga atau putusan pengadilan.",
    contoh: [
      "Tanah/bangunan milik negara yang digugat oleh pihak lain di pengadilan",
      "BMN yang diklaim oleh lebih dari satu instansi",
      "Sertifikat tanah BMN tumpang tindih dengan sertifikat pihak swasta",
      "BMN yang disita/diblokir terkait perkara hukum"
    ],
    penanganan: "Teliti berkas perkara pengadilan terkait BMN. Catat status sengketa beserta nomor perkara dan pihak bersengketa. Pisahkan dari kategori barang lainnya.",
    tindak_lanjut: [
      "Koordinasi dengan bagian hukum instansi",
      "Pantau perkembangan putusan pengadilan",
      "Jika putusan inkracht: Tindak lanjut sesuai putusan",
      "Laporkan ke DJKN untuk penanganan lebih lanjut"
    ]
  }
};

const SUB_KLASIFIKASI_INFO = {
  "Kesalahan Kodefikasi": {
    maksud: "BMN tercatat dengan kode barang yang tidak sesuai dengan jenis/spesifikasi barang sebenarnya. Misalnya kode untuk Laptop tapi sebenarnya adalah Printer.",
    contoh: "Kode barang 3.05.01.05.007 (Meja Kerja) seharusnya 3.05.01.05.003 (Meja Rapat), karena salah input saat pencatatan awal.",
    penanganan: "Lakukan koreksi kode barang pada SIMAK-BMN. Ubah kode barang ke kode yang benar sesuai klasifikasi BMN.",
    alur: "1. Identifikasi kode yang salah → 2. Tentukan kode yang benar → 3. Buat Surat Koreksi Pencatatan → 4. Input perubahan di SIMAK-BMN → 5. Verifikasi hasil koreksi"
  },
  "Pencatatan Ganda": {
    maksud: "BMN yang sama tercatat lebih dari satu kali dalam SIMAK-BMN, sehingga muncul NUP ganda untuk satu barang fisik yang sama.",
    contoh: "1 unit AC tercatat 2 kali dengan NUP berbeda karena diinput ulang saat mutasi antar ruangan.",
    penanganan: "Hapus/koreksi NUP yang duplikat dan pertahankan satu NUP yang valid. Pastikan jumlah fisik sesuai dengan jumlah pencatatan.",
    alur: "1. Identifikasi NUP ganda → 2. Tentukan NUP yang valid → 3. Buat Surat Koreksi → 4. Hapus NUP duplikat di SIMAK-BMN → 5. Rekonsiliasi data"
  },
  "BMN Tercatat di Satker Lain": {
    maksud: "BMN secara fisik ada di satker ini, namun pencatatannya berada di satker lain, atau sebaliknya — tercatat di satker ini tapi fisiknya ada di satker lain.",
    contoh: "Kendaraan dinas tercatat di Satker A namun sudah dipinjampakaikan ke Satker B sejak 3 tahun lalu tanpa proses transfer.",
    penanganan: "Koordinasi dengan satker terkait untuk proses transfer BMN atau pengembalian BMN ke satker yang tercatat.",
    alur: "1. Identifikasi satker pemegang fisik → 2. Koordinasi antar satker → 3. Proses transfer/hibah/mutasi → 4. Update pencatatan di kedua satker → 5. Verifikasi"
  },
  "Kegiatan Perencanaan/Pengembangan Dicatat Sebagai BMN Tersendiri": {
    maksud: "Biaya perencanaan, konsultansi, atau pengembangan yang seharusnya menjadi bagian dari nilai perolehan aset utama (dikapitalisasi), namun tercatat sebagai BMN tersendiri.",
    contoh: "Biaya konsultan perencanaan gedung Rp 500 juta tercatat sebagai BMN tersendiri, padahal seharusnya menambah nilai gedung yang dibangun.",
    penanganan: "Lakukan penggabungan nilai ke aset utama (kapitalisasi). Hapus pencatatan BMN tersendiri dan tambahkan nilainya ke BMN induk.",
    alur: "1. Identifikasi BMN perencanaan/pengembangan → 2. Tentukan aset induk yang sesuai → 3. Kapitalisasi nilai → 4. Hapus NUP tersendiri → 5. Update nilai aset induk di SIMAK-BMN"
  },
  "BMN Objek Alih Status/Pemindahtanganan/Penghapusan": {
    maksud: "BMN yang sudah melalui proses alih status, pemindahtanganan (hibah/jual), atau penghapusan, tetapi masih tercatat aktif dalam SIMAK-BMN.",
    contoh: "Kendaraan yang sudah dihibahkan ke Pemda tahun lalu tapi belum dihapus dari pencatatan SIMAK-BMN Kementerian.",
    penanganan: "Proses penghapusan pencatatan sesuai dokumen pendukung (SK Penghapusan, Berita Acara Hibah, dll) yang sudah ada.",
    alur: "1. Kumpulkan dokumen pendukung → 2. Verifikasi kelengkapan dokumen → 3. Proses penghapusan di SIMAK-BMN → 4. Arsipkan dokumen → 5. Laporan penghapusan"
  },
  "Penggabungan BMN Satu Kesatuan Fungsi": {
    maksud: "Beberapa BMN yang seharusnya dicatat sebagai satu kesatuan fungsi (satu unit), namun tercatat terpisah-pisah sebagai BMN individu.",
    contoh: "Komputer, monitor, keyboard, dan mouse yang merupakan 1 unit PC workstation tercatat sebagai 4 NUP terpisah.",
    penanganan: "Gabungkan BMN-BMN tersebut menjadi satu NUP sebagai satu kesatuan fungsi. Hapus NUP terpisah yang tidak diperlukan.",
    alur: "1. Identifikasi BMN yang satu kesatuan → 2. Tentukan NUP utama → 3. Gabungkan nilai → 4. Buat Surat Koreksi → 5. Hapus NUP komponen di SIMAK-BMN"
  },
  "Kesalahan Pencatatan Pihak Ketiga": {
    maksud: "Kesalahan pencatatan yang dilakukan oleh pihak ketiga (kontraktor, vendor, konsultan) saat proses input data BMN awal.",
    contoh: "Kontraktor salah menginput spesifikasi dan kuantitas barang pada saat serah terima pekerjaan pengadaan.",
    penanganan: "Koordinasi dengan pihak ketiga untuk klarifikasi data. Lakukan koreksi berdasarkan dokumen kontrak dan BAST yang benar.",
    alur: "1. Identifikasi kesalahan → 2. Klarifikasi dengan pihak ketiga → 3. Kumpulkan dokumen pendukung → 4. Buat Surat Koreksi → 5. Perbaiki data di SIMAK-BMN"
  },
  "Tidak Ditemukan Fisiknya": {
    maksud: "BMN yang secara fisik benar-benar tidak ada/hilang di lokasi yang tercatat maupun di lokasi lain dalam lingkup satker.",
    contoh: "Laptop inventaris yang tidak ditemukan di ruangan manapun, dan tidak ada catatan peminjaman atau pemindahan.",
    penanganan: "Buat kronologis hilangnya BMN, laporkan ke atasan, dan siapkan dokumen untuk proses Tuntutan Ganti Rugi (TGR) jika diperlukan.",
    alur: "1. Penelusuran menyeluruh di semua lokasi → 2. Buat kronologis → 3. Lapor ke pimpinan → 4. Proses SPTJM → 5. Proses TGR/Penghapusan sesuai ketentuan"
  },
  "Tidak Dapat Ditelusuri": {
    maksud: "BMN yang tidak dapat dilacak keberadaan maupun informasinya karena keterbatasan data, pergantian pejabat, atau catatan yang tidak lengkap.",
    contoh: "BMN dari pengadaan tahun 2005 yang tidak ada lagi pejabat/pegawai yang mengetahui keberadaannya dan dokumen pendukungnya hilang.",
    penanganan: "Lakukan upaya penelusuran maksimal. Jika tetap tidak ditemukan, siapkan Berita Acara penelusuran dan dokumen pendukung untuk penghapusan.",
    alur: "1. Upaya penelusuran mendalam → 2. Wawancara pegawai/mantan pejabat → 3. Buat Berita Acara → 4. Proses SPTJM → 5. Ajukan penghapusan BMN"
  },
  "Tertimpa Bangunan Lain/Beralih Fungsi": {
    maksud: "BMN (biasanya tanah/bangunan) yang tertimpa oleh pembangunan baru atau telah beralih fungsi sehingga tidak dapat diidentifikasi sebagai BMN awal.",
    contoh: "Bangunan gudang lama yang sudah dibongkar dan di atasnya dibangun gedung baru, namun pencatatan gudang lama belum dihapus.",
    penanganan: "Dokumentasikan kondisi saat ini, kumpulkan bukti perubahan fisik, dan proses sesuai ketentuan penghapusan BMN.",
    alur: "1. Dokumentasi kondisi saat ini (foto, koordinat) → 2. Kumpulkan bukti perubahan → 3. Buat Berita Acara → 4. Proses SPTJM → 5. Ajukan penghapusan dan pencatatan aset baru"
  },
  "Kegiatan Renovasi Dicatat Sebagai BMN Tersendiri": {
    maksud: "Biaya renovasi/rehabilitasi yang seharusnya menambah nilai BMN induk justru dicatat sebagai BMN baru tersendiri, sehingga fisiknya tak pernah ditemukan sebagai barang terpisah.",
    contoh: "Renovasi atap gedung dicatat sebagai satu NUP 'Renovasi Gedung', padahal yang ada di lapangan hanya gedungnya.",
    penanganan: "Gabungkan nilai renovasi ke BMN induknya, lalu hapus NUP renovasi yang berdiri sendiri melalui Surat Koreksi.",
    alur: "1. Identifikasi BMN induk yang direnovasi → 2. Pastikan renovasi menambah masa manfaat/nilai → 3. Kapitalisasi ke NUP induk → 4. Buat Surat Koreksi → 5. Hapus NUP renovasi terpisah"
  },
  "Kesalahan Kodefikasi/Klasifikasi (Bukan Objek Revaluasi)": {
    maksud: "BMN tercatat dengan kode/klasifikasi golongan yang keliru sehingga masuk daftar yang seharusnya bukan haknya — misalnya tercatat sebagai aset tetap padahal persediaan.",
    contoh: "Barang habis pakai tercatat dengan kode Peralatan dan Mesin, lalu ikut terdaftar sebagai objek yang dicari saat inventarisasi aset tetap.",
    penanganan: "Tetapkan kode dan golongan yang benar sesuai penggolongan BMN, lalu ajukan koreksi pencatatan. Barangnya sendiri tidak hilang.",
    alur: "1. Tentukan kode & golongan yang benar → 2. Kumpulkan dokumen perolehan → 3. Buat Surat Koreksi → 4. Perbaiki kode di pencatatan → 5. Pastikan tak lagi masuk daftar objek yang keliru"
  },
  // ── Sebab kedaruratan & keadaan kahar ──────────────────────────────────
  // Panduan di bawah adalah KAIDAH INTERNAL SATKER, bukan kutipan pasal:
  // tidak ada nomor peraturan yang diklaim di sini. Rujukan formalnya
  // menyusul setelah pertanyaan di docs/SITASI-DOKUMEN-RESMI.md terjawab.
  "Hilang / Dicuri": {
    maksud: "BMN yang hilang karena diduga dicuri atau diambil pihak yang tidak berhak, bukan sekadar tidak ditemukan saat pencarian.",
    contoh: "Proyektor ruang rapat hilang setelah gedung dimasuki orang tak dikenal pada malam hari; pintu ditemukan rusak.",
    penanganan: "Laporkan ke kepolisian secepatnya dan simpan tanda bukti laporannya. Buat kronologis lengkap dengan waktu, tempat, dan saksi. Nilai apakah ada unsur kelalaian penyimpanan.",
    alur: "1. Amankan lokasi & dokumentasikan → 2. Lapor ke pimpinan → 3. Lapor polisi, simpan bukti lapor → 4. Buat kronologis & kumpulkan keterangan saksi → 5. Proses SPTJM → 6. Nilai TGR bila ada kelalaian → 7. Usul penghapusan"
  },
  "Kebakaran": {
    maksud: "BMN musnah atau rusak tak terpulihkan akibat kebakaran, baik di dalam gedung satker maupun di lokasi penyimpanan lain.",
    contoh: "Perangkat komputer di ruang arsip terbakar akibat korsleting listrik; sisa fisiknya tidak dapat diidentifikasi lagi.",
    penanganan: "Kumpulkan keterangan resmi instansi pemadam kebakaran dan dokumentasi lokasi. Daftar BMN terdampak dibuat per NUP, bukan digabung, agar nilainya dapat dipertanggungjawabkan.",
    alur: "1. Utamakan keselamatan orang → 2. Dokumentasikan lokasi & sisa fisik (foto/video) → 3. Minta keterangan pemadam kebakaran → 4. Daftar BMN terdampak per NUP → 5. Buat Berita Acara kejadian → 6. Proses SPTJM → 7. Usul penghapusan"
  },
  "Bencana Alam": {
    maksud: "BMN hilang atau musnah akibat peristiwa alam di luar kendali satker — banjir, gempa, tanah longsor, angin puting beliung, dan sejenisnya.",
    contoh: "Meubelair dan arsip di lantai dasar hanyut terbawa banjir; sebagian tidak ditemukan kembali.",
    penanganan: "Kumpulkan keterangan kejadian dari instansi berwenang setempat (mis. badan penanggulangan bencana atau kelurahan). Dokumentasikan kondisi lokasi sesegera mungkin karena buktinya cepat hilang.",
    alur: "1. Dokumentasikan kondisi lokasi sebelum dibersihkan → 2. Lapor ke pimpinan → 3. Minta keterangan kejadian dari instansi berwenang → 4. Daftar BMN terdampak per NUP → 5. Buat Berita Acara kejadian → 6. Proses SPTJM → 7. Usul penghapusan"
  },
  "Kerusuhan / Huru-hara": {
    maksud: "BMN hilang atau rusak akibat kerusuhan, penjarahan, atau gangguan keamanan massal yang berada di luar kendali satker.",
    contoh: "Kendaraan dinas dirusak dan sebagian komponennya hilang saat terjadi kerusuhan di sekitar kantor.",
    penanganan: "Kumpulkan keterangan kepolisian dan dokumentasi kejadian. Bedakan BMN yang hilang dari yang rusak namun masih ada fisiknya — keduanya jalur tindak lanjutnya berbeda.",
    alur: "1. Utamakan keselamatan orang → 2. Dokumentasikan kerusakan → 3. Lapor polisi & simpan bukti lapor → 4. Pisahkan daftar hilang vs rusak → 5. Buat Berita Acara kejadian → 6. Proses SPTJM → 7. Usul penghapusan"
  },
  "Rusak Total / Hancur": {
    maksud: "BMN yang fisiknya masih dapat ditunjukkan tetapi sudah hancur sama sekali sehingga tidak dapat diidentifikasi maupun difungsikan lagi.",
    contoh: "Genset tertimpa reruntuhan bangunan; badannya remuk dan nomor serinya tidak terbaca.",
    penanganan: "Dokumentasikan sisa fisiknya sebagai bukti. Karena barangnya masih ada, tindak lanjutnya condong ke pemusnahan/penghapusan, bukan pelaporan kehilangan.",
    alur: "1. Dokumentasikan sisa fisik & lokasi → 2. Buat Berita Acara kondisi → 3. Nilai apakah masih ada nilai sisa → 4. Proses SPTJM → 5. Usul pemusnahan/penghapusan"
  },
  "Sebab Lain (Diuraikan)": {
    maksud: "Sebab yang sudah DITELITI dan disimpulkan, tetapi tidak cocok dengan pilihan mana pun di atas. Bukan untuk sebab yang belum diteliti — biarkan sub-klasifikasi kosong bila penelitian belum selesai.",
    contoh: "BMN terbawa pihak ketiga saat pemindahan kantor dan belum dapat ditarik kembali meski sudah ditelusuri.",
    penanganan: "Uraikan sebabnya selengkap mungkin di kolom Uraian — kolom itulah yang akan dibaca pemeriksa, karena kategorinya sendiri tidak menjelaskan apa pun.",
    alur: "1. Selesaikan penelusuran → 2. Tulis uraian sebab selengkapnya → 3. Kumpulkan bukti pendukung → 4. Buat Berita Acara → 5. Proses SPTJM → 6. Usul penghapusan"
  }
};

const ClassificationInfoCard = ({ subKlasifikasi, klasifikasi }) => {
  const [expanded, setExpanded] = React.useState(false);
  const info = subKlasifikasi ? SUB_KLASIFIKASI_INFO[subKlasifikasi] : null;
  const klasInfo = klasifikasi ? KLASIFIKASI_INFO[klasifikasi] : null;

  if (!info && klasInfo) {
    return (
      <div className={`mt-1.5 rounded-md border text-[10px] overflow-hidden ${
        klasifikasi === "Kesalahan Pencatatan" ? "bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-700" : "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700"
      }`}>
        <div className="px-2.5 py-1.5 flex items-start gap-1.5">
          <Info className="w-3 h-3 mt-0.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <span className="font-semibold">{klasInfo.icon} {klasifikasi}:</span>{" "}
            <span className="text-muted-foreground">{klasInfo.maksud}</span>
            <p className="mt-1 text-muted-foreground italic">{klasInfo.penanganan}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!info) return null;

  return (
    <div className="mt-1.5 rounded-md border border-blue-200 dark:border-blue-700 bg-gradient-to-b from-blue-50 to-slate-50 dark:from-blue-900/20 dark:to-slate-800/20 overflow-hidden text-[10px]">
      <button
        type="button"
        onClick={() => setExpanded(p => !p)}
        className="w-full px-2.5 py-1.5 flex items-center gap-1.5 hover:bg-blue-100/50 dark:hover:bg-blue-900/30 transition-colors text-left"
      >
        <HelpCircle className="w-3 h-3 text-blue-500 dark:text-blue-400 flex-shrink-0" />
        <span className="font-semibold text-blue-800 dark:text-blue-300 flex-1 truncate">Panduan: {subKlasifikasi}</span>
        <ChevronRight className={`w-3 h-3 text-blue-400 transition-transform ${expanded ? 'rotate-90' : ''}`} />
      </button>

      {expanded && (
        <div className="px-2.5 pb-2.5 space-y-2 border-t border-blue-100 dark:border-blue-800">
          <div className="pt-2">
            <div className="flex items-center gap-1 mb-0.5">
              <BookOpen className="w-2.5 h-2.5 text-blue-600 dark:text-blue-400" />
              <span className="font-bold text-blue-700 dark:text-blue-300">Maksud & Pengertian</span>
            </div>
            <p className="text-muted-foreground leading-relaxed pl-3.5">{info.maksud}</p>
          </div>
          <div className="bg-card rounded p-2 border border-blue-200 dark:border-blue-800">
            <div className="flex items-center gap-1 mb-0.5">
              <span className="text-[9px]">💡</span>
              <span className="font-bold text-emerald-700 dark:text-emerald-400">Contoh Kasus</span>
            </div>
            <p className="text-muted-foreground leading-relaxed pl-3.5 italic">"{info.contoh}"</p>
          </div>
          <div>
            <div className="flex items-center gap-1 mb-0.5">
              <Wrench className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
              <span className="font-bold text-amber-700 dark:text-amber-400">Cara Penanganan</span>
            </div>
            <p className="text-muted-foreground leading-relaxed pl-3.5">{info.penanganan}</p>
          </div>
          <div className="bg-card rounded p-2 border border-amber-200 dark:border-amber-800">
            <div className="flex items-center gap-1 mb-1">
              <ArrowRight className="w-2.5 h-2.5 text-violet-600 dark:text-violet-400" />
              <span className="font-bold text-violet-700 dark:text-violet-400">Alur Tindak Lanjut</span>
            </div>
            <div className="pl-3.5 space-y-0.5">
              {info.alur.split(' → ').map((step, i) => (
                <div key={i} className="flex items-start gap-1">
                  <span className="bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 rounded-full w-3.5 h-3.5 flex items-center justify-center font-bold flex-shrink-0 mt-0.5 text-[8px]">
                    {step.match(/^(\d+)\./)?.[1] || i+1}
                  </span>
                  <span className="text-muted-foreground">{step.replace(/^\d+\.\s*/, '')}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const StatusInfoCard = ({ status }) => {
  const [expanded, setExpanded] = React.useState(false);
  const info = BERLEBIH_SENGKETA_INFO[status];
  if (!info) return null;
  const colorMap = { purple: { bg: "bg-purple-50 dark:bg-purple-900/20", border: "border-purple-200 dark:border-purple-700", text: "text-purple-700 dark:text-purple-400", accent: "text-purple-800 dark:text-purple-300", badge: "bg-purple-100 dark:bg-purple-800/50" }, rose: { bg: "bg-rose-50 dark:bg-rose-900/20", border: "border-rose-200 dark:border-rose-700", text: "text-rose-700 dark:text-rose-400", accent: "text-rose-800 dark:text-rose-300", badge: "bg-rose-100 dark:bg-rose-800/50" } };
  const c = colorMap[info.color] || colorMap.purple;
  return (
    <div className={`mt-1.5 rounded-md border ${c.border} ${c.bg} overflow-hidden text-[10px]`}>
      <button type="button" onClick={() => setExpanded(p => !p)} className={`w-full px-2.5 py-1.5 flex items-center gap-1.5 hover:opacity-80 transition-colors text-left`}>
        <Info className={`w-3 h-3 ${c.text} flex-shrink-0`} />
        <span className={`font-semibold ${c.accent} flex-1`}>{info.icon} {status}: {info.maksud.slice(0, 80)}...</span>
        <ChevronRight className={`w-3 h-3 ${c.text} transition-transform ${expanded ? 'rotate-90' : ''}`} />
      </button>
      {expanded && (
        <div className="px-2.5 pb-2.5 space-y-2 border-t border-border/50">
          <div className="pt-2">
            <div className="flex items-center gap-1 mb-0.5"><BookOpen className="w-2.5 h-2.5 text-blue-600 dark:text-blue-400" /><span className="font-bold text-blue-700 dark:text-blue-300">Pengertian</span></div>
            <p className="text-muted-foreground leading-relaxed pl-3.5">{info.maksud}</p>
          </div>
          <div className="bg-card rounded p-2 border border-border">
            <div className="flex items-center gap-1 mb-1"><span className="text-[9px]">💡</span><span className="font-bold text-emerald-700">Contoh Kasus</span></div>
            <ul className="pl-3.5 space-y-0.5">{info.contoh.map((c, i) => <li key={i} className="text-muted-foreground flex items-start gap-1"><span className="text-emerald-500 mt-0.5">•</span>{c}</li>)}</ul>
          </div>
          <div>
            <div className="flex items-center gap-1 mb-0.5"><Wrench className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" /><span className="font-bold text-amber-700 dark:text-amber-400">Cara Penanganan</span></div>
            <p className="text-muted-foreground leading-relaxed pl-3.5">{info.penanganan}</p>
          </div>
          <div className="bg-card rounded p-2 border border-amber-200 dark:border-amber-800">
            <div className="flex items-center gap-1 mb-1"><ArrowRight className="w-2.5 h-2.5 text-violet-600 dark:text-violet-400" /><span className="font-bold text-violet-700 dark:text-violet-400">Tindak Lanjut</span></div>
            <ul className="pl-3.5 space-y-0.5">{info.tindak_lanjut.map((t, i) => (
              <li key={i} className="flex items-start gap-1"><span className="bg-violet-100 text-violet-700 rounded-full w-3.5 h-3.5 flex items-center justify-center font-bold flex-shrink-0 mt-0.5 text-[8px]">{i+1}</span><span className="text-muted-foreground">{t}</span></li>
            ))}</ul>
          </div>
        </div>
      )}
    </div>
  );
};


const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

// BAST usang: kode/nama aset SEKARANG berbeda dari snapshot saat BAST
// dilampirkan (reklasifikasi / ganti nama) → BAST terakhir merujuk data lama.
// Aset tanpa snapshot (BAST era lama) tidak ditandai (tanpa positif palsu).
const _bastUsangDari = (src) => {
  const s = src?.bast_snapshot;
  if (!src?.bast_file_id || !s) return false;
  const n = (x) => String(x || "").trim().replace(/\s+/g, " ");
  return n(src.asset_code) !== n(s.kode) || n(src.asset_name) !== n(s.nama);
};

const _bastInfoDari = src => src?.amanah_bast && Object.keys(src.amanah_bast).length > 0
  ? { terkelola: true, bast_id: src.amanah_bast.bast_id, filename: src.bast_terakhir?.nomor || "" }
  : src?.bast_file_id
    ? { file_id: src.bast_file_id, filename: src.bast_filename || "", usang: _bastUsangDari(src) }
    : null;

const axiosLargeUpload = axios.create({
  timeout: 120000,
  maxContentLength: Infinity,
  maxBodyLength: Infinity
});

// Separate instance → does NOT run App.js's global request interceptor, so it
// must attach the JWT bearer token itself. Without this a direct save (the
// path not routed through the optimistic queue) reaches the backend with no
// Authorization header and 401s. Token is read at request time to stay fresh.
axiosLargeUpload.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token && !config.headers?.Authorization) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  config = terapkanHeaderSatker(config);
    return config;
});

/**
 * Pull the current user from localStorage so every asset save carries the
 * audit identity in request headers. This axios instance is separate from
 * `axios.defaults` and therefore does NOT inherit the global interceptor
 * registered in DashboardPage — without this, the backend audit log + WS
 * notifications recorded "Unknown" for changes made through this form.
 */
function getAuditHeaders() {
  try {
    const raw = localStorage.getItem("user");
    if (!raw) return {};
    const u = JSON.parse(raw);
    const name = u?.name || u?.username || "";
    const id = u?.id || "";
    const headers = {};
    if (name) headers["X-Audit-User"] = name;
    if (id) headers["X-Audit-User-Id"] = id;
    return headers;
  } catch {
    return {};
  }
}

// Photos are already client-compressed via compressImageFile() at capture time.
// Only photos that are still large (>500KB) go through server-side Tinify —
// saves bandwidth + Tinify quota for the common case.
const SKIP_THRESHOLD = 500 * 1024; // bytes

const compressOnePhoto = async (photo, { localOnly = false } = {}) => {
  const bytes = dataUrlBytes(photo);
  if (bytes > 0 && bytes <= SKIP_THRESHOLD) return photo;

  // 1) Server-side Tinify — best ratio, but needs connectivity.
  //    Dilewati pada alur kamera beruntun (localOnly): surveyor tidak boleh
  //    menunggu round-trip per foto hanya untuk lanjut ke aset berikutnya.
  if (navigator.onLine && !localOnly) {
    try {
      const r = await axios.post(`${API}/compress-image`, { image_data: photo });
      if (r.data.success && r.data.compressed_data) return r.data.compressed_data;
    } catch { /* jatuh ke kompresi lokal di bawah */ }
  }

  // 2) Offline / server gagal: kompresi lokal via canvas (resize 1920px, JPEG
  //    q0.85) — mencegah base64 mentah menembus batas payload 14MB saat offline
  try {
    const local = await compressDataUrl(photo, { reuseCameraOutput: true });
    // Jangan pernah hasilkan output lebih besar dari aslinya
    if (dataUrlBytes(local) < bytes) return local;
    return photo;
  } catch {
    // 3) Canvas juga gagal (format tak didukung) — terpaksa kirim apa adanya
    return photo;
  }
};

const compressPhotos = async (photos, opts) => {
  const compressed = [];
  for (const photo of photos) {
    compressed.push(await compressOnePhoto(photo, opts));
  }
  return compressed;
};

// ============================================================================
// INLINE FIELD VALIDATION
// ============================================================================
// Which form section (tab) each errorable field lives in — lets us switch to
// the tab containing the first error before scrolling/focusing it.
const FIELD_SECTION = {
  asset_code: "basic", asset_name: "basic", NUP: "basic", category: "basic",
  koordinat_latitude: "basic", koordinat_longitude: "basic",
  pengguna_jabatan: "basic", condition: "basic", status: "basic",
  kode_register: "basic", inventory_status: "basic",
  stiker_status: "basic", stiker_ukuran: "basic",
  nomor_spm: "procurement", perolehan_dari_nama: "procurement",
  jenis_dokumen_pengadaan: "procurement", nomor_kontrak: "procurement", cara_bayar_kontrak: "procurement", nomor_bukti_perolehan: "procurement",
  supplier: "procurement",
};

// Best-effort mapping of a server /validate error STRING to the offending field
// so it can be shown inline. Order matters (most specific first). Anything that
// matches nothing here stays in the summary block. See routes/validation.py +
// routes/imports.py:validate_import_row for the source strings.
const SERVER_ERROR_FIELD_PATTERNS = [
  [/kode register/i, "kode_register"],
  [/kombinasi kode barang|\bNUP\b/i, "NUP"],
  [/kode aset|kode barang|asset_code/i, "asset_code"],
  [/nomor spm|\bspm\b/i, "nomor_spm"],
  [/jenis dokumen pengadaan/i, "jenis_dokumen_pengadaan"],
  [/kategori|category/i, "category"],
  [/kondisi|condition/i, "condition"],
  [/stiker_ukuran|ukuran stiker/i, "stiker_ukuran"],
  [/stiker_status|status stiker/i, "stiker_status"],
  [/inventory_status|status inventaris/i, "inventory_status"],
  [/\bstatus\b/i, "status"],
];
function mapServerErrorToField(msg) {
  if (typeof msg !== "string") return null;
  for (const [re, field] of SERVER_ERROR_FIELD_PATTERNS) {
    if (re.test(msg)) return field;
  }
  return null;
}

const AssetForm = memo(({
  isOpen,
  onClose,
  activity,
  categories,
  editAsset,
  onSubmitSuccess,
  onOptimisticSubmit,
  onSaveAndNavigate,
  onCameraReviewSaved,
  onExitToNewAsset,
  assetIndex = -1,
  totalAssetsInView = 0,
  hasMoreToLoad = false,
  saveQueueLength = 0,
  inventoryMode = false,
  onShowCategoryManager,
  onOpenKartu,
  onOpenTimeline,
  onOpenLokasiDenah,
  closeGuardRef,
  alwaysExpanded = false
}) => {
  // Awalan id unik per instans form — menautkan <Label htmlFor> ke inputnya
  // (WCAG 1.3.1/4.1.2) tanpa risiko id ganda bila form dirender dua kali.
  const idForm = useId();
  const idF = (nama) => `${idForm}-${nama}`;
  const [formSection, setFormSection] = useState("basic");
  const [formErrors, setFormErrors] = useState([]);
  // Inline per-field validation: { [fieldName]: message }. Rendered as a red
  // border + helper text beneath the offending input, cleared on change.
  const [fieldErrors, setFieldErrors] = useState({});
  // Bumped on a failed submit to trigger the scroll-to-first-error effect even
  // when the target tab didn't change (setFormSection would be a no-op then).
  const [errorScrollNonce, setErrorScrollNonce] = useState(0);
  const pendingScrollFieldRef = useRef(null);
  const formScrollRef = useRef(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitBusyRef = useRef(false);
  submitBusyRef.current = isSubmitting;
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false);
  const [categorySearch, setCategorySearch] = useState("");
  const [showGuide, setShowGuide] = useState(false);
  // Mode inventarisasi lapangan: false = tampilan cepat (InventoryFieldSheet),
  // true = form lengkap. Direset ke false setiap kali pindah aset.
  const [showFullForm, setShowFullForm] = useState(false);
  const navigationIntentRef = useRef(null); // 'next' | 'prev' | null
  
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);
  const bastInputRef = useRef(null);
  // One-shot penanda agar dialog pilihan Mode Kamera Penuh hanya ditawarkan
  // SEKALI per sesi form aset baru (tidak muncul lagi setiap render).
  const autoCameraFiredRef = useRef(false);

  // Dokumen BAST tersimpan di server (GridFS): {file_id, filename} — hanya
  // bermakna pada mode edit (unggah butuh asset id).
  const [bastInfo, setBastInfo] = useState(null);
  // Keterangan PSP baca-saja (dari server) — lihat bagian Pengadaan.
  const [infoPspAset, setInfoPspAset] = useState(null);
  const [bastUploading, setBastUploading] = useState(false);

  const emptyForm = useMemo(() => emptyAssetForm(activity?.id), [activity?.id]);

  const [formData, setFormData] = useState(emptyForm);
  const [pinBusy, setPinBusy] = useState(false);
  const [rambuBusy, setRambuBusy] = useState(false);
  const markerBusy = pinBusy || rambuBusy;
  const [editId, setEditId] = useState(null);
  // Auto-isi GARANSI dari inventarisasi sebelumnya: saat kode barang + NUP
  // dan/atau kode register sama dengan aset yang pernah tercatat DAN kolom
  // garansi masih kosong, tanggal berakhir garansi terbawa otomatis
  // (offline-tolerant: gagal fetch = diam; tetap bisa isi manual).
  const [garansiOtomatis, setGaransiOtomatis] = useState(false);
  useEffect(() => {
    const kode = String(formData.asset_code || "").trim();
    const nup = String(formData.NUP || "").trim();
    const reg = String(formData.kode_register || "").trim();
    if (formData.garansi_hingga || (!reg && !(kode && nup))) return undefined;
    const t = setTimeout(async () => {
      try {
        const r = await axios.get(`${API}/assets/garansi-sebelumnya`, {
          params: { kode_register: reg, asset_code: kode, NUP: nup,
                    exclude_id: editId || "" },
        });
        if (r.data?.garansi_hingga) {
          setFormData((p) => (p.garansi_hingga ? p
            : { ...p, garansi_hingga: r.data.garansi_hingga }));
          setGaransiOtomatis(true);
        }
      } catch { /* offline / tak ada riwayat — biarkan manual */ }
    }, 600);
    return () => clearTimeout(t);
  }, [formData.asset_code, formData.NUP, formData.kode_register,
      formData.garansi_hingga, editId]);
  // Peringatan kodefikasi LIVE (§5A Prinsip 2, non-blocking): hasil cek
  // GET /integritas/cek-kode untuk asset_code saat ini — hanya info, tak
  // pernah memblokir simpan (data lama boleh punya kode tak terdaftar).
  const [kodefikasiWarn, setKodefikasiWarn] = useState(null);
  // Nama resmi barang dari referensi (bila kode terdaftar penuh) → tanda "terhubung".
  const [kodeRefNama, setKodeRefNama] = useState("");
  // Pemilih kode barang dari referensi kodefikasi (#K, offline-tolerant).
  // kodeResults: array = hasil, null = referensi tak tersedia (offline), [] = kosong.
  const [kodePickerOpen, setKodePickerOpen] = useState(false);
  const [kodeQuery, setKodeQuery] = useState("");
  const [kodeResults, setKodeResults] = useState([]);
  const [kodeLoading, setKodeLoading] = useState(false);
  // Pemilih pengguna dari Master Pegawai (#R3, offline-tolerant). pegawaiAll:
  // undefined = belum dimuat, null = tak tersedia (offline), array = daftar.
  const [pegawaiAll, setPegawaiAll] = useState(undefined);
  const [pegawaiPickerOpen, setPegawaiPickerOpen] = useState(false);
  const [kartuTapOpen, setKartuTapOpen] = useState(false); // tap kartu e-KTP → isi pengguna
  const [pegawaiQuery, setPegawaiQuery] = useState("");
  // Saringan kelompok pemilih pengguna (PGW-08). Bawaan Internal — perilaku
  // lama; eksternal/pihak ketiga dicari di direktori bersama (server).
  const [kelompokPemilih, setKelompokPemilih] = useState("internal");
  const [tataranPemilih, setTataranPemilih] = useState("pusat");
  // Asset version (OCC): appended as ?v= cache-buster to all media streaming
  // URLs (photo strip, checklist photos/PDFs) so the browser cache is busted
  // whenever the asset changes.
  const [assetVersion, setAssetVersion] = useState(1);
  // Metadata server baca-saja, di luar formData/diff/payload simpan.
  const [infoDenahAset, setInfoDenahAset] = useState(null);
  const [isFormLoading, setIsFormLoading] = useState(false);
  // Offline edit: form initialized from the cached list row (offline snapshot)
  // because GET /assets/{id} was unreachable — shows a notice, media unavailable.
  const [offlineNotice, setOfflineNotice] = useState(false);
  // Saran nama ruangan (master #294) untuk datalist field Lokasi — agar penamaan
  // ruangan KONSISTEN (dasar DBR/KIR yang rapi). Best-effort, tetap boleh teks bebas.
  const [ruanganNames, setRuanganNames] = useState([]);
  // Master unit organisasi, rata berurut pohon. Dipakai pemilih unit di bawah;
  // gagal memuat (mis. luring) hanya membuatnya jatuh ke dua select lama.
  const [unitPohon, setUnitPohon] = useState([]);
  // Tingkat puncak satker — dua select warisan di bawah menulis ke kolom
  // eselon KE-BERAPA. Dipatok ke eselon1/eselon2, unit sebuah Lapas tercatat
  // sebagai Eselon I miliknya, dan laporan mengelompokkan barangnya di sana.
  const [akarUnit, setAkarUnit] = useState(levelAkar());

  useEffect(() => {
    if (!isOpen || unitPohon.length) return undefined;
    let cancelled = false;
    axios.get(`${API}/unit-kerja`).then((r) => {
      if (cancelled) return;
      const arr = Array.isArray(r.data) ? r.data : (r.data?.items || []);
      setAkarUnit(levelAkar(r.data?.level_akar));
      setUnitPohon(susunPohonUnit(arr));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isOpen, unitPohon.length]);

  // Hanya unit yang berada DI DALAM lingkup kegiatan ini — permintaan pemilik:
  // "buat sistem tampil sesuai eselon yang dicatat di dalam kegiatan sehingga
  // tetap menyajikan data sesuai dengan tupoksinya dan tidak membingungkan
  // akibat semakin banyak data input". Lingkup kosong = seluruh unit satker.
  const unitPilihan = useMemo(
    () => unitDalamLingkup(unitPohon, activity?.lingkup_unit || []),
    [unitPohon, activity]);

  // Muat saran ruangan sekali saat form dibuka (best-effort; offline diabaikan).
  useEffect(() => {
    if (!isOpen || ruanganNames.length) return undefined;
    let cancelled = false;
    axios.get(`${API}/ruangan`).then((r) => {
      if (cancelled) return;
      setRuanganNames((r.data?.items || [])
        .map((x) => [x.kode_ruangan, x.nama_ruangan].filter(Boolean).join(" — "))
        .filter(Boolean));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isOpen, ruanganNames.length]);

  // Muat Master Pegawai sekali saat form dibuka (best-effort; untuk pemilih
  // pengguna & peringatan "NIP belum terdaftar"). Offline diabaikan (null).
  useEffect(() => {
    if (!isOpen || pegawaiAll !== undefined) return undefined;
    let cancelled = false;
    axios.get(`${API}/pegawai`).then((r) => {
      if (!cancelled) setPegawaiAll(r.data?.items || []);
    }).catch(() => { if (!cancelled) setPegawaiAll(null); });
    return () => { cancelled = true; };
  }, [isOpen, pegawaiAll]);

  // Cek kodefikasi LIVE (debounce) saat Kode Aset berubah: peringatan lunak bila
  // prefix kode tak terdaftar di referensi. Non-blocking, best-effort — gagal /
  // offline diabaikan diam-diam (tak mengganggu input). §5A Prinsip 2 (#271).
  useEffect(() => {
    const kode = (formData.asset_code || "").trim();
    if (!isOpen || !kode) { setKodefikasiWarn(null); setKodeRefNama(""); return undefined; }
    let cancelled = false;
    const t = setTimeout(async () => {
      // Peringatan (cek-kode) + nama resmi (lookup) sekaligus; keduanya
      // best-effort — offline/gagal diabaikan diam-diam (tak mengganggu input).
      const [cek, lk] = await Promise.allSettled([
        axios.get(`${API}/integritas/cek-kode?asset_code=${encodeURIComponent(kode)}`),
        axios.get(`${API}/kodefikasi/lookup/${encodeURIComponent(kode)}`),
      ]);
      if (cancelled) return;
      const cekData = cek.status === "fulfilled" ? cek.value.data : null;
      setKodefikasiWarn(cekData && cekData.peringatan ? cekData : null);
      const lkData = lk.status === "fulfilled" ? lk.value.data : null;
      setKodeRefNama(lkData?.uraian_terdalam || "");
    }, 500);
    return () => { cancelled = true; clearTimeout(t); };
  }, [formData.asset_code, isOpen]);

  // Cari kode barang di referensi saat pemilih terbuka (debounce, offline-tolerant).
  useEffect(() => {
    if (!kodePickerOpen) return undefined;
    let cancelled = false;
    setKodeLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await axios.get(`${API}/kodefikasi`, {
          params: { search: kodeQuery.trim(), page_size: 30 } });
        if (!cancelled) setKodeResults(r.data?.items || []);
      } catch {
        if (!cancelled) setKodeResults(null); // referensi tak tersedia (offline)
      } finally {
        if (!cancelled) setKodeLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [kodePickerOpen, kodeQuery]);

  // Dirty tracking: store original data + modification flags
  const originalDataRef = useRef(null);
  const asetDenahAktifRef = useRef(null);
  asetDenahAktifRef.current = editAsset?.id;
  const photosModifiedRef = useRef(false);
  const checklistModifiedRef = useRef(false);
  // True begitu pengguna MEMILIH status inventarisasi secara manual di form ini
  // (Select penuh atau chip lapangan). Saat true, auto-promosi status (foto +
  // koordinat → "Ditemukan") DIMATIKAN agar pilihan pengguna — termasuk revert
  // ke "Belum Diinventarisasi" pada aset ber-foto — menetap. Direset tiap form
  // dibuka / aset berganti.
  const statusDipilihManualRef = useRef(false);
  // True once the photo strip for the CURRENT edit target was built from the
  // light fetch (photo_count → streaming thumbnail URLs).
  // While false, photoItems does NOT reflect the photos stored server-side —
  // photo_ops must then keep every existing photo by index or a save that
  // merely ADDS a photo would silently delete all the old ones.
  const mediaLoadedRef = useRef(false);

  // Lazy load: full checklist data (with photo data URLs and PDF data URLs) is
  // only fetched once the user opens the "Dokumen" tab — keeps initial form
  // load fast for the common case where the user only edits text fields.
  const [checklistFullLoaded, setChecklistFullLoaded] = useState(false);
  const [checklistFullLoading, setChecklistFullLoading] = useState(false);
  // Ref guard: prevents the lazy-load effect from re-triggering when its own
  // setState calls bump `checklistFullLoading` and re-run the effect, whose
  // cleanup would then cancel the in-flight request and leave the loader
  // spinning forever.
  const checklistFetchStartedRef = useRef(false);

  // Derive isEditing from prop immediately — no flash of "Tambah Baru"
  const isEditing = !!editAsset;

  // Reset penanda "status dipilih manual" tiap form dibuka atau aset berganti,
  // agar auto-promosi status kembali aktif untuk aset berikutnya.
  useEffect(() => { statusDipilihManualRef.current = false; }, [isOpen, editId]);

  // Photo items: tracks each photo as {type: 'existing'|'new', thumbnail, originalIndex?, newData?}
  const [photoItems, setPhotoItems] = useState([]);
  // Cermin ref dari photoItems — WAJIB dibaca oleh handleSubmit, bukan state-nya.
  //
  // handleSubmit adalah useCallback yang larik dep-nya TIDAK memuat photoItems
  // (dan sengaja dibiarkan begitu: memasukkannya membuat identitas handler
  // berubah tiap jepretan, dan handler itu dipegang oleh alur beruntun Mode
  // Kamera Penuh). Akibatnya closure-nya bisa BASI. Asimetrinya yang menggigit:
  // jalur galeri cabang edit memanggil setPhotoItems DAN setFormData, sehingga
  // closure kebetulan ikut segar; jalur kamera cabang edit hanya setPhotoItems
  // lalu return — closure tetap memegang larik LAMA. Patch terkirim dengan
  // photo_ops.add kosong, chip barisnya berakhir "saved", dan byte fotonya
  // sudah tak ada di perangkat karena snapshot luring memang membuang foto.
  // Foto surveyor hilang tanpa satu pesan pun.
  //
  // Ref ini hanya untuk DUA bacaan di handleSubmit (hasPhoto & pembangun
  // photo_ops). Bacaan di JSX dan currentPhotoCount tetap memakai state, karena
  // di sanalah re-render memang dibutuhkan.
  const photoItemsRef = useRef(photoItems);
  photoItemsRef.current = photoItems;

  // === DRAF (perubahan belum disimpan) — lihat lib/drafAset.js ===
  // Autosave ke IndexedDB agar isian & foto selamat dari Back tak sengaja,
  // tutup form, reload, maupun tab di-kill. Autosave baru aktif setelah
  // pemeriksaan/pemulihan draf untuk kunci aktif selesai (drafSiapRef).
  const userIdDraf = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("user") || "null")?.id || ""; } catch { return ""; }
  }, []);
  const kunciAktif = kunciDraf(userIdDraf, activity?.id, editAsset?.id);
  const kunciAktifRef = useRef(kunciAktif);
  kunciAktifRef.current = kunciAktif;
  const drafSiapRef = useRef(null);      // kunci yang sudah diperiksa → autosave boleh jalan
  const drafAdaRef = useRef(false);      // draf kunci aktif tertunda/tertulis di IDB
  const drafTertundaRef = useRef(null);  // { timer, rec } — tulis berdebounce
  const drafGagalRef = useRef(false);    // penulisan terakhir gagal (mis. kuota penuh)
  const sidikTersimpanRef = useRef(null); // keadaan yang SUDAH diserahkan ke antrean simpan
  const [drafInfo, setDrafInfo] = useState(null); // { updatedAt, bentrok, versiBerubah }
  const [muatUlangNonce, setMuatUlangNonce] = useState(0);
  const unduhCadanganDraf = () => {
    const rec = bangunRekamanDraf({ key: kunciAktif, userId: userIdDraf, activityId: activity?.id,
      assetId: editAsset?.id, isEditing, formData, original: originalDataRef.current, photoItems,
      photosModified: photosModifiedRef.current, baseVersion: assetVersion, checklistModified: checklistModifiedRef.current });
    const url = URL.createObjectURL(new Blob([JSON.stringify(rec)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "aman-draf-aset.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const drafWritingRef = useRef(Promise.resolve());
  const drafBusyRef = useRef(false);
  const tulisDrafSekarang = useCallback(() => {
    const t = drafTertundaRef.current;
    if (!t) return drafWritingRef.current;
    clearTimeout(t.timer);
    drafTertundaRef.current = null;
    drafBusyRef.current = true;
    const work = drafWritingRef.current.catch(() => {}).then(() => simpanDraf(t.rec));
    drafWritingRef.current = work;
    work.then(() => { drafGagalRef.current = false; }).catch((error) => {
      if (!drafGagalRef.current) toast.error(error?.message || "Draf tidak bisa disimpan. Jangan tutup halaman; unduh cadangan atau periksa ruang penyimpanan.", { duration: Infinity });
      drafGagalRef.current = true;
      if (drafWritingRef.current === work && kunciAktifRef.current === t.rec.key && !drafTertundaRef.current) drafTertundaRef.current = { rec: t.rec };
    }).finally(() => { if (drafWritingRef.current === work) drafBusyRef.current = false; });
    return work;
  }, []);
  const batalDrafTertunda = useCallback(() => {
    const t = drafTertundaRef.current;
    if (t) clearTimeout(t.timer);
    drafTertundaRef.current = null;
  }, []);
  // Dipanggil SEBELUM form berganti aset/di-reset oleh efek init: tulis draf
  // yang masih tertunda, beri tahu bila aset sebelumnya punya draf, lalu
  // matikan autosave sampai pemeriksaan draf kunci baru selesai.
  const lepasDrafLama = () => {
    if (drafAdaRef.current && drafSiapRef.current) {
      toast.info("Perubahan aset sebelumnya yang belum disimpan tersimpan sebagai draf — buka lagi asetnya untuk melanjutkan", { duration: 4000 });
    }
    tulisDrafSekarang().catch(() => {});
    drafAdaRef.current = false;
    drafSiapRef.current = null;
    sidikTersimpanRef.current = null;
    setDrafInfo(null);
  };
  // Setelah keadaan form diserahkan ke jalur simpan: draf tak diperlukan lagi.
  const selesaikanDrafRef = useRef(null);
  selesaikanDrafRef.current = async (key, sidik, mulaiSimpan) => {
    if (kunciAktifRef.current === key) {
      batalDrafTertunda();
      drafAdaRef.current = false;
      sidikTersimpanRef.current = sidik;
      setDrafInfo(null);
    }
    await drafWritingRef.current.catch(() => {});
    // A durable outbox receipt already protects the payload if draft cleanup fails.
    try { await hapusDraf(key, { pertahankanKonflikSejak: mulaiSimpan }); } catch { toast.error("Aset sudah masuk antrean, tetapi draf lama belum dapat dibersihkan."); }
  };
  // Pemeriksaan draf aset BARU (dipanggil saat form kosong disiapkan/dibuka).
  const periksaDrafBaruRef = useRef(null);
  const drafDiperiksaRef = useRef(null); // kunci yang pemeriksaannya sedang berjalan
  periksaDrafBaruRef.current = () => {
    const key = kunciDraf(userIdDraf, activity?.id, null);
    if (drafDiperiksaRef.current === key) return undefined;
    drafDiperiksaRef.current = key;
    let batal = false;
    muatDraf(key).then((d) => {
      if (drafDiperiksaRef.current === key) drafDiperiksaRef.current = null;
      if (batal || kunciAktifRef.current !== key) return;
      if (d) {
        setFormData(pulihkanDrafBaru({ draf: d, emptyForm: emptyAssetForm(activity?.id) }));
        photosModifiedRef.current = (d.fotoBaru || []).length > 0;
        if (Array.isArray(d.checklist)) checklistModifiedRef.current = true;
        drafAdaRef.current = true;
        setDrafInfo({ updatedAt: d.updatedAt, bentrok: [], versiBerubah: false });
        toast.info("Draf aset baru yang belum disimpan dipulihkan", { duration: 3000 });
      }
      drafSiapRef.current = key;
    });
    return () => { batal = true; if (drafDiperiksaRef.current === key) drafDiperiksaRef.current = null; };
  };
  // Terapkan hasil pulihkanDrafEdit ke state form (fungsional: ketikan yang
  // sudah masuk sejak fase 1 tidak tertimpa kecuali field yang ada di draf).
  const terapkanDrafEdit = (d, r) => {
    if (r.fotoDisusun) {
      photosModifiedRef.current = true;
      setPhotoItems(r.items);
    }
    if (Array.isArray(r.checklist)) checklistModifiedRef.current = true;
    setFormData(prev => {
      const next = { ...prev };
      for (const k of r.diubah) next[k] = r.formData[k];
      next.thumbnail_index = r.formData.thumbnail_index;
      next.stiker_photo_index = r.formData.stiker_photo_index;
      if (r.fotoDisusun) next.photos = r.items.map(it => (it.type === "existing" ? "__existing__" : it.newData));
      if (Array.isArray(r.checklist)) next.document_checklist = r.checklist;
      return next;
    });
    drafAdaRef.current = true;
    setDrafInfo({ updatedAt: d.updatedAt, bentrok: r.bentrok, versiBerubah: r.versiBerubah });
    toast.info(r.versiBerubah
      ? "Draf dipulihkan — data server sudah berubah sejak draf dibuat, periksa sebelum menyimpan"
      : "Draf perubahan yang belum disimpan dipulihkan", { duration: 4000 });
  };

  // Load edit data when editAsset changes — two-phase: light data first, then media separately.
  // Keyed by editAsset?.id (not object identity) + an initialized-id guard, so
  // list refreshes or re-clicks that merely re-point the same row can never
  // re-run init and wipe in-progress typing.
  const initializedIdRef = useRef(null);
  useEffect(() => {
    if (editAsset) {
      if (initializedIdRef.current === editAsset.id) return; // same row already loaded — keep user's typing
      initializedIdRef.current = editAsset.id;
      lepasDrafLama();
      const kunciEdit = kunciDraf(userIdDraf, activity?.id, editAsset.id);
      const drafP = muatDraf(kunciEdit);
      setIsFormLoading(true);
      setEditId(editAsset.id);
      setFormSection("basic");
      setShowFullForm(false);
      setFormErrors([]);
      setFieldErrors({});
      setIsSubmitting(false);
      setOfflineNotice(false);
      setInfoDenahAset(null);
      originalDataRef.current = null;
      photosModifiedRef.current = false;
      checklistModifiedRef.current = false;
      mediaLoadedRef.current = false;
      setChecklistFullLoaded(false);
      setChecklistFullLoading(false);
      checklistFetchStartedRef.current = false;
      setPhotoItems([]);
      setBastInfo(null);
      setBastUploading(false);
      let cancelled = false;
      // OFFLINE FALLBACK: initialize the form from the cached list row (the
      // offline snapshot / list projection carries every text field incl.
      // version). Media (photos, full checklist) stays unloaded — the guards
      // in handleSubmit keep the save non-destructive for those. Saving flows
      // through the optimistic queue with baseVersion from this same row.
      const initFromCacheRow = async () => {
        const lightData = buildEditFormData(editAsset, activity?.id);
        setAssetVersion(Number(editAsset.version) || 1);
        setBastInfo(_bastInfoDari(editAsset));
        // Baris cache luring memakai proyeksi daftar yang SAMA dengan daring,
        // jadi `psp` ikut tersimpan di snapshot dan No. PSP tetap terbaca
        // saat petugas kehilangan sinyal.
        setInfoPspAset(editAsset.psp || null);
        setInfoDenahAset(editAsset);
        setFormData(lightData);
        // Diff baseline = same cached row, so submit PATCHes only what the
        // user actually changed while offline.
        originalDataRef.current = { ...lightData, _photoCount: Number(editAsset.photo_count) || 0 };
        setOfflineNotice(true);
        setIsFormLoading(false);
        const d = await drafP;
        if (cancelled) return;
        if (d) {
          // Luring: foto server tak ada di strip → hanya foto BARU + isian yang
          // dipulihkan; penghapusan foto lama menunggu daring (aman, tak merusak).
          const r = pulihkanDrafEdit({ draf: d, lightData, existingItems: [],
            versiKini: Number(editAsset.version) || null, mediaLoaded: false });
          terapkanDrafEdit(d, r);
        }
        drafSiapRef.current = kunciEdit;
      };
      (async () => {
        // Known-offline: the GET below cannot succeed — open from cache
        // immediately (no error toast, no unusable form).
        if (!navigator.onLine) { await initFromCacheRow(); return; }
        try {
          // Phase 1: Fetch lightweight data (no base64 photos/documents)
          const r = await axios.get(`${API}/assets/${editAsset.id}?exclude_media=true`);
          if (cancelled) return;
          const a = r.data;
          const lightData = buildEditFormData(a, activity?.id);
          setBastInfo(_bastInfoDari(a));
          // Keterangan PSP turunan dari server — SENGAJA di luar formData:
          // ia tidak pernah dikirim balik saat simpan (baca-saja), jadi tak
          // boleh ikut perbandingan "ada perubahan" milik originalDataRef.
          setInfoPspAset(a.psp || null);
          setInfoDenahAset(a);
          setFormData(lightData);
          setIsFormLoading(false);

          // Phase 2: Build the photo strip from streaming URLs — no /media
          // roundtrip anymore. Each thumbnail is a plain <img> hitting
          // GET /assets/{id}/photos/{i}?thumb=1, so images load independently
          // (progressive) and are cached by the browser (the endpoint sends
          // Cache-Control/ETag; ?v={version} busts the cache after every edit).
          // These are public GET endpoints — same posture as the checklist
          // photo/PDF streaming URLs — because <img> cannot send auth headers.
          // Checklist metadata (checked/notes/counts) already came with the
          // light fetch; thumbnails + sentinels load via /checklist-full when
          // the "Dokumen" tab opens.
          const photoCount = Number(a.photo_count) || 0;
          const version = Number(a.version) || 1;
          setAssetVersion(version);
          const items = Array.from({ length: photoCount }, (_, i) => ({
            type: 'existing',
            thumbnail: authMediaUrl(`${API}/assets/${editAsset.id}/photos/${i}?thumb=1&v=${version}`),
            originalIndex: i,
          }));
          setPhotoItems(items);
          // photoItems now mirrors the server-side photo list (indices from the
          // authoritative photo_count of the light fetch), so photo_ops can
          // safely derive keep[] from it — same contract the /media load had.
          mediaLoadedRef.current = true;

          // Keep photos array length correct for validation / count display.
          const placeholderPhotos = Array(photoCount).fill("__existing__");
          originalDataRef.current = { ...lightData, photos: placeholderPhotos, _photoCount: photoCount };
          startTransition(() => {
            setFormData(prev => ({ ...prev, photos: placeholderPhotos }));
          });
          const d = await drafP;
          if (cancelled) return;
          if (d) {
            const r = pulihkanDrafEdit({ draf: d, lightData, existingItems: items,
              versiKini: version, mediaLoaded: true });
            terapkanDrafEdit(d, r);
          }
          drafSiapRef.current = kunciEdit;
        } catch (err) {
          if (cancelled) return;
          if (!err?.response) {
            // Network-level failure (offline / server unreachable) → cache row
            await initFromCacheRow();
          } else {
            // Server answered with an error (404 asset deleted, 401, …) —
            // cached data would be misleading here; keep the explicit error.
            toast.error("Gagal memuat data aset");
            setIsFormLoading(false);
            setIsSubmitting(false);
          }
        }
      })();
      return () => { cancelled = true; };
    } else {
      initializedIdRef.current = null;
      lepasDrafLama();
      setFormData({...emptyForm});
      setEditId(null);
      setInfoDenahAset(null);
      setAssetVersion(1);
      setFormSection("basic");
      setShowFullForm(false);
      setFormErrors([]);
      setFieldErrors({});
      setCategorySearch("");
      setIsSubmitting(false);
      setIsFormLoading(false);
      setOfflineNotice(false);
      originalDataRef.current = null;
      photosModifiedRef.current = false;
      checklistModifiedRef.current = false;
      mediaLoadedRef.current = false;
      setChecklistFullLoaded(false);
      setChecklistFullLoading(false);
      checklistFetchStartedRef.current = false;
      setPhotoItems([]);
      setBastInfo(null);
      setBastUploading(false);
      return periksaDrafBaruRef.current();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editAsset?.id, activity?.id, muatUlangNonce]);

  const resetForm = useCallback(() => {
    setFormData({...emptyForm});
    setInfoDenahAset(null);
    setEditId(null);
    setAssetVersion(1);
    setFormSection("basic");
    setFormErrors([]);
    setFieldErrors({});
    setCategorySearch("");
    setOfflineNotice(false);
    originalDataRef.current = null;
    photosModifiedRef.current = false;
    checklistModifiedRef.current = false;
    mediaLoadedRef.current = false;
    setChecklistFullLoaded(false);
    setChecklistFullLoading(false);
    checklistFetchStartedRef.current = false;
    setPhotoItems([]);
    setBastInfo(null);
    setBastUploading(false);
  }, [emptyForm]);

  // Jumlah aset tersimpan selama sesi Kamera Penuh (indikator alur beruntun).
  const [cameraSavedCount, setCameraSavedCount] = useState(0);

  // IDENTITAS "ASET YANG SEDANG DIKERJAKAN" — penanda gerbong. Dua peristiwa
  // yang berarti gerbong berganti: pindah ke aset lain, atau
  // simpan-lalu-siapkan-aset-baru. Dipakai SEMUA jalur asinkron di berkas ini
  // (kamera penuh, unggah galeri/kamera OS, dan permintaan GPS) untuk menolak
  // hasil yang datang terlambat ke aset yang keliru.
  //
  // Deklarasinya sengaja DI SINI, di atas fetchGPS dan seluruh pemakainya,
  // supaya urutan bacanya jelas: penanda dulu, baru yang memakainya.
  const sesiAset = buatSesiAset(editAsset?.id, cameraSavedCount);
  // Ditulis SAAT RENDER, bukan lewat useEffect. Efek baru berjalan setelah
  // paint, sehingga tepat setelah form berpindah aset ref-nya masih memegang
  // aset LAMA sementara layar sudah menampilkan yang BARU — hasil pertama aset
  // baru justru akan ditolak sebagai "asing". Nilainya murni turunan state dan
  // penulisannya idempoten, jadi aman diulang pada render berulang.
  const sesiAsetRef = useRef(sesiAset);
  sesiAsetRef.current = sesiAset;

  // Auto-fill GPS coordinates from device location
  const [gpsLoading, setGpsLoading] = useState(false);
  const fetchGPS = useCallback(() => {
    if (!navigator.geolocation) { toast.error("GPS tidak didukung di browser ini"); return; }
    setGpsLoading(true);
    // PENANDA GERBONG untuk KOORDINAT. acquireAccuratePosition menunggu akurasi
    // membaik — bisa belasan detik — dan menulis lewat DUA jalur: onUpdate tiap
    // fix, dan .then() di akhir. Tanpa penanda ini, koordinat yang diminta
    // untuk aset A bisa mendarat di aset B yang keburu dibuka pengguna, dan
    // tak ada apa pun di layar yang memberi tahu bahwa titiknya salah barang.
    const sesiSaatMinta = sesiAsetRef.current;
    const masihAsetIni = () => !fotoNyasar(sesiSaatMinta, sesiAsetRef.current);
    // Realtime: koordinat diperbarui tiap fix yang lebih akurat, lalu diambil
    // yang paling tepat. maximumAge:0 memastikan bukan koordinat lama (ter-cache).
    acquireAccuratePosition({
      onUpdate: ({ lat, lng }) => {
        if (!masihAsetIni()) return;
        setFormData(p => ({ ...p, susunanPasangan: null, koordinat_latitude: lat, koordinat_longitude: lng }));
      },
    }).then(({ lat, lng, accuracy }) => {
      simpanGpsTerakhir(lat, lng, accuracy);
      setGpsLoading(false);
      if (!masihAsetIni()) {
        toast.error("Koordinat tidak diterapkan — form sudah berpindah aset saat GPS didapat");
        return;
      }
      setFormData(p => ({ ...p, susunanPasangan: null, koordinat_latitude: lat, koordinat_longitude: lng }));
      toast.success(`Koordinat GPS diperbarui${Number.isFinite(accuracy) ? ` (±${Math.round(accuracy)} m)` : ""}`);
    }).catch(err => {
      setGpsLoading(false);
      if (err?.code === 1) toast.error("Akses lokasi ditolak. Izinkan di pengaturan browser.");
      else toast.error("Gagal mendapatkan lokasi GPS");
    });
  }, []);

  // Lazy-load full checklist (with photo data URLs and PDF data URLs) when the
  // user opens the "Dokumen" tab for the first time on an existing asset. This
  // keeps the initial form open instant while still ensuring the data needed
  // to render thumbnails / open PDFs / safely save modifications is present
  // before the user can interact.
  //
  // Implementation note: the loading flags are intentionally NOT in the deps
  // array. If they were, our own setState calls would re-run the effect, the
  // cleanup would flip `cancelled = true` on the in-flight request, and the
  // loader would spin forever (no setState ever flips loaded=true). We use a
  // ref guard instead so we still only fire once per asset.
  useEffect(() => {
    if (!isEditing) return;
    if (formSection !== "documents") return;
    if (!editId) return;
    if (checklistFetchStartedRef.current) return;
    checklistFetchStartedRef.current = true;
    setChecklistFullLoading(true);
    let cancelled = false;
    (async () => {
      try {
        // 60s timeout so a stalled request shows a clear error instead of an
        // infinite spinner. /checklist-full now returns metadata only (photos
        // streamed individually) so the response is small.
        const r = await axios.get(`${API}/assets/${editId}/checklist-full`, { timeout: 60000 });
        if (cancelled) return;
        const fullChecklist = r.data?.document_checklist || [];
        setFormData(prev => {
          const merged = gabungMediaChecklist(prev.document_checklist || [], fullChecklist);
          if (originalDataRef.current) {
            originalDataRef.current = {
              ...originalDataRef.current,
              document_checklist: merged.map(i => ({ ...i })),
            };
          }
          return { ...prev, document_checklist: merged };
        });
        setChecklistFullLoaded(true);
      } catch (err) {
        if (!cancelled) {
          // Reset guard so user can retry by switching tabs
          checklistFetchStartedRef.current = false;
          const msg = err?.code === "ECONNABORTED"
            ? "Waktu muat habis (60s). Cek koneksi atau hubungi admin."
            : !err?.response
              ? "Checklist dokumen butuh koneksi — buka kembali tab ini saat online."
              : `Gagal memuat data dokumen aset (HTTP ${err.response.status})`;
          toast.error(msg);
        }
      } finally {
        if (!cancelled) setChecklistFullLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [formSection, editId, isEditing]);

  // Auto-get GPS only for EDIT mode when asset has no coords AND inventory mode is active.
  // Cache GPS: bila fix terakhir masih segar (< 5 menit) pakai langsung agar form
  // instan terisi, lalu tetap minta fix baru di background (hanya menimpa bila
  // pengguna belum mengetik koordinat lain sejak nilai cache diterapkan).
  //
  // PENTING (perbaikan): guard juga pada KOORDINAT ASET (prop editAsset), bukan
  // hanya formData. Saat form baru dibuka, efek init (setFormData) belum sempat
  // mengisi formData sehingga formData.koordinat_* masih kosong pada render
  // pertama — tanpa cek editAsset, aset yang SUDAH punya lat/lng ikut memicu
  // auto-cari GPS. Kini bila aset sudah punya koordinat, TIDAK auto-cari; tunggu
  // pengguna menekan "Ambil GPS" lalu simpan.
  useEffect(() => {
    const asetSudahBerkoordinat = !!(editAsset?.koordinat_latitude && editAsset?.koordinat_longitude);
    if (isOpen && isEditing && inventoryMode && !asetSudahBerkoordinat
        && !formData.koordinat_latitude && !formData.koordinat_longitude) {
      // Fix pinjaman dari aset SEBELUMNYA hanya boleh dipakai bila ia memang
      // layak: akurasinya diketahui, cukup sempit, dan belum basi (lihat
      // lib/gpsCache.js). Dulu setiap fix ikut tersimpan tanpa gerbang, jadi
      // titik ±800 m di dalam gedung pun bisa mendarat di aset lain seolah
      // hasil survei — melewati gerbang ±8 m yang dipatuhi rana kamera.
      const pinjaman = ambilGpsTerakhir();
      if (pinjaman) {
        const { lat, lng } = pinjaman;
        setFormData(p => (!p.koordinat_latitude && !p.koordinat_longitude) ? { ...p, susunanPasangan: null, koordinat_latitude: lat, koordinat_longitude: lng } : p);
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            pos => {
              const freshLat = pos.coords.latitude.toFixed(6);
              const freshLng = pos.coords.longitude.toFixed(6);
              simpanGpsTerakhir(freshLat, freshLng, pos.coords.accuracy);
              setFormData(p => (p.koordinat_latitude === lat && p.koordinat_longitude === lng) ? { ...p, susunanPasangan: null, koordinat_latitude: freshLat, koordinat_longitude: freshLng } : p);
            },
            () => {
              // Fix segar GAGAL. Dulu nilai pinjaman dibiarkan menetap di
              // kolom lalu ikut tersimpan — aset ini tercatat di titik aset
              // lain. Sekarang dibersihkan kembali (hanya bila memang masih
              // nilai pinjaman itu, bukan yang sudah diketik pengguna) dan
              // surveyor diberi tahu supaya menekan "Ambil GPS" sendiri.
              setFormData(p => (p.koordinat_latitude === lat && p.koordinat_longitude === lng)
                ? { ...p, susunanPasangan: null, koordinat_latitude: "", koordinat_longitude: "" } : p);
              toast.warning("Belum dapat sinyal GPS — tekan \"Ambil GPS\" saat sudah di lokasi aset");
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
          );
        }
      } else {
        fetchGPS();
      }
    }
  }, [isOpen, isEditing, inventoryMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Aset BARU di mode inventarisasi: tawarkan PILIHAN (sekali per sesi form
  // aset baru) untuk masuk Mode Kamera Penuh ala Timemark — halaman kamera
  // fullscreen dengan jam berjalan, GPS live, info aset, edit info, dan hapus
  // foto — atau tetap mengisi form biasa. Tidak lagi membuka kamera otomatis.
  const [cameraPromptOpen, setCameraPromptOpen] = useState(false);
  const [fullCameraOpen, setFullCameraOpen] = useState(false);
  const [cameraAutoScan, setCameraAutoScan] = useState(false);
  useEffect(() => {
    // Tawarkan dialog pilihan SEKALI saat membuka form aset baru — tapi tidak
    // saat kita sudah berada di dalam Mode Kamera Penuh (mis. transisi tinjau→baru).
    if (isOpen && !isEditing && inventoryMode && !fullCameraOpen) {
      if (autoCameraFiredRef.current) return;
      autoCameraFiredRef.current = true;
      setCameraPromptOpen(true);
      return;
    }
    // Reset one-shot HANYA saat form benar-benar tertutup, bukan tiap pindah aset.
    if (!isOpen) { autoCameraFiredRef.current = false; setCameraPromptOpen(false); setFullCameraOpen(false); }
  }, [isOpen, isEditing, inventoryMode, fullCameraOpen]);

  // Back HP saat dialog pilihan kamera terbuka → tutup dialognya saja
  useBackGuard(useCallback(() => setCameraPromptOpen(false), []), cameraPromptOpen);

  // Foto dari Mode Kamera Penuh: dataURL sudah ≤1920px q0.85 (setara pipeline
  // kompresi form) + sudah distempel waktu/GPS — langsung masuk daftar foto.
  //
  // SATU GERBONG SATU ASET. Foto tidak diterima begitu saja: ia membawa penanda
  // aset MANA yang sedang di depan kamera saat rana ditekan (`sesiJepret`), dan
  // ditolak bila form sudah berpindah aset sejak itu. Tanpa penanda ini, foto
  // yang jepretannya bersamaan dengan penyimpanan bisa mendarat di aset
  // BERIKUTNYA — padahal watermark di badan fotonya mencantumkan kode & NUP
  // aset sebelumnya, sehingga bukti visual dan data induknya bercerita berbeda.
  // Perhatikan jalur `isEditing` yang menunggu pembuatan thumbnail: penantian
  // itulah celah yang membuat penanda ini perlu diperiksa DUA KALI — sebelum
  // dan sesudah await.
  const addCameraPhoto = useCallback(async (dataUrl, sesiJepret) => {
    const asing = () => fotoNyasar(sesiJepret, sesiAsetRef.current);
    if (asing()) {
      toast.error("Foto tidak disimpan — form sudah berpindah aset saat foto diambil");
      return;
    }
    photosModifiedRef.current = true;
    if (isEditing) {
      // Saat edit OFFLINE, foto server yang sudah ada belum dimuat ke photoItems
      // (mediaLoadedRef false) — hitung dari _photoCount agar batas 6 tetap benar.
      const existingUnloaded = mediaLoadedRef.current ? 0 : (originalDataRef.current?._photoCount || 0);
      if (photoItems.length + existingUnloaded >= 6) { toast.error("Maks 6 foto"); return; }
      const thumb = await generateThumbnailFromDataUrl(dataUrl, 100, 0.7).catch(() => dataUrl);
      // Periksa ULANG: pembuatan thumbnail di atas bisa memakan waktu, dan
      // selama itu surveyor mungkin sudah berpindah aset.
      if (asing()) {
        toast.error("Foto tidak disimpan — form sudah berpindah aset saat foto diproses");
        return;
      }
      setPhotoItems(prev => (prev.length + existingUnloaded >= 6 ? prev : [...prev, { type: "new", thumbnail: thumb, newData: dataUrl }]));
      return;
    }
    setFormData(p => {
      if (p.photos.length >= 6) { toast.error("Maks 6 foto"); return p; }
      return {
        ...p,
        photos: [...p.photos, dataUrl],
        ...(p.inventory_status === "Belum Diinventarisasi" && p.photos.length === 0 ? { inventory_status: "Ditemukan" } : {}),
      };
    });
  }, [isEditing, photoItems.length]);

  // GPS PINTAR (#4): selama sesi kamera SATU aset, watchPosition mengalirkan fix
  // {lat,lng,accuracy} terus-menerus. Alih-alih memakai fix TERAKHIR (yang bisa
  // ber-jitter / kurang akurat), koordinat dikunci ke jepretan PALING AKURAT —
  // hanya di-commit bila fix ini lebih akurat (accuracy lebih kecil) daripada
  // yang terbaik sejauh ini; fix pertama selalu dipakai. Commit jadi jarang
  // (akurasi membaik lalu berhenti), sekaligus ringan untuk HP low-end. Reset
  // "fix terbaik" per aset via efek [editAsset?.id, cameraSavedCount] di bawah.
  const bestGpsAccuracyRef = useRef(null);
  const handleCameraGpsFix = useCallback((fix) => {
    const lat = fix?.lat, lng = fix?.lng;
    if (lat == null || lng == null) return;
    simpanGpsTerakhir(lat, lng, fix?.accuracy);
    // JANGAN menimpa koordinat aset yang SUDAH tersurvei. Tombol ◀/▶ di Mode
    // Kamera Penuh membuka aset lama untuk ditinjau tanpa surveyor harus
    // kembali ke tempatnya — dan GPS live yang terus mengalir dulu diam-diam
    // mengganti titik tersimpan aset itu dengan posisi surveyor saat ini.
    // Aturan ini bukan kebijakan baru: efek auto-GPS di berkas yang sama sudah
    // memakai penjaga `asetSudahBerkoordinat`; jalur kamera kini mematuhinya
    // juga. Untuk survei ulang yang memang disengaja, tombol "Ambil GPS" tetap
    // tersedia dan bersifat eksplisit.
    if (editAsset?.koordinat_latitude && editAsset?.koordinat_longitude) return;
    const best = bestGpsAccuracyRef.current;
    if (best && !lebihAkurat(fix, best)) return; // sudah punya yang lebih akurat
    bestGpsAccuracyRef.current = fix;
    setFormData(p => (p.koordinat_latitude === lat && p.koordinat_longitude === lng ? p : { ...p, susunanPasangan: null, koordinat_latitude: lat, koordinat_longitude: lng }));
  }, [editAsset?.koordinat_latitude, editAsset?.koordinat_longitude]);

  // Clear a single field's inline error (used on change so the red state
  // disappears as soon as the user starts correcting the field).
  const clearFieldError = useCallback((name) => {
    setFieldErrors(prev => {
      if (!prev[name]) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }, []);

  const handleInputChange = useCallback(e => {
    const { name, value } = e.target;
    // Koordinat dirapikan SAAT DIKETIK, bukan hanya saat disimpan: petugas yang
    // mengetik "-1,4001" harus segera melihat "-1.4001" di kolomnya, supaya
    // yang tampak di layar sama dengan yang tersimpan.
    const isi = (name === "koordinat_latitude" || name === "koordinat_longitude")
      ? normalisasiKoordinat(value) : value;
    setFormData(p => {
      const next = { ...p, [name]: isi };
      if (name === "koordinat_latitude" || name === "koordinat_longitude") {
        delete next.susunanPasangan;
      }
      if (name === "jenis_dokumen_pengadaan" && (isNonKontrak(isi) || isNonKontrak(p[name]))) {
        next.nomor_kontrak = "";
      }
      return next;
    });
    clearFieldError(name);
  }, [clearFieldError]);

  // Pilih kode dari referensi kodefikasi → isi asset_code + nama (bila kosong).
  const onPickKode = useCallback((item) => {
    setFormData(p => ({
      ...p,
      asset_code: item.kode,
      asset_name: (p.asset_name || "").trim() ? p.asset_name : (item.uraian || ""),
    }));
    clearFieldError("asset_code");
    clearFieldError("asset_name");
    setKodePickerOpen(false);
    setKodeQuery("");
  }, [clearFieldError]);

  // Hasil pemilih pegawai (filter client-side by nama/NIP). null = offline.
  const pegawaiResults = useMemo(() => {
    if (!Array.isArray(pegawaiAll)) return pegawaiAll;   // undefined/null diteruskan
    // Pegawai MENINGGAL DUNIA tak dapat dipilih sebagai pemegang aset baru —
    // almarhum tak mungkin menerima serah terima. Aset yang sudah tercatat atas
    // namanya TIDAK terhapus; penyelesaiannya lewat pengembalian BMN almarhum.
    const hidup = pegawaiAll.filter((p) => String(p?.status || "") !== "meninggal");
    const q = pegawaiQuery.trim().toLowerCase();
    const list = !q ? hidup : hidup.filter((p) =>
      [p.nama, p.nip].some((v) => String(v || "").toLowerCase().includes(q)));
    return list.slice(0, 40);
  }, [pegawaiAll, pegawaiQuery]);

  // NIP pengguna ditanyakan ke penjawab kelompok (PGW-08) setelah berhenti
  // mengetik — bukan tiap tombol, supaya tak membanjiri server.
  const [nipTunda, setNipTunda] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setNipTunda((formData.pengguna_nip || "").trim()), 500);
    return () => clearTimeout(t);
  }, [formData.pengguna_nip]);
  const petaKelompokNip = useKelompokOrang(nipTunda ? [nipTunda] : []);
  // Peringatan lunak: NIP tak dikenal di Master Pegawai MAUPUN direktori
  // orang luar — menurut penjawab kelompok, bukan daftar yang kebetulan
  // termuat. Belum terjawab (luring/gagal) → tanpa peringatan.
  const penggunaNipWarn = useMemo(() => {
    const nip = (formData.pengguna_nip || "").trim();
    if (!nip || nip !== nipTunda) return false;
    return petaKelompokNip[nip] === null;
  }, [formData.pengguna_nip, nipTunda, petaKelompokNip]);

  // Pilih pegawai dari master → isi user (nama) + pengguna_nip + jabatan.
  // Jabatan DITIMPA bila master punya nilainya — memilih orang BERBEDA tidak
  // boleh menyisakan jabatan orang sebelumnya (temuan audit #490).
  const onPickPegawai = useCallback((p) => {
    setFormData(prev => ({
      ...prev,
      user: p.nama || prev.user,
      pengguna_nip: p.nip || prev.pengguna_nip,
      pengguna_jabatan: (p.jabatan || "").trim() || prev.pengguna_jabatan,
    }));
    clearFieldError("user");
    clearFieldError("pengguna_nip");
    setPegawaiPickerOpen(false);
    setPegawaiQuery("");
  }, [clearFieldError]);

  // Urutan NUP dummy: logika bersama di lib/dummyNup.js (satu sumber urutan
  // dengan tambah-cepat di peta aset — localStorage key & cache modul sama).
  const reserveDummyNup = useCallback(
    (assetCode, categoryLabel) => reserveDummyNupLib(activity?.id, assetCode, categoryLabel),
    [activity?.id]);

  // Kategori "dummy" + NUP otomatis untuk Mode Kamera Penuh: surveyor tidak
  // perlu memilih kategori — Kode Aset di-set ke kategori dummy dan NUP dinomori
  // otomatis, unik & berurutan per perangkat (lihat reserveDummyNup).
  const applyDummyCategory = useCallback(async () => {
    const dummy = (categories || []).find(c => /dummy/i.test(c.label || ""));
    if (!dummy) return;
    setFormData(p => ({ ...p, category: dummy.label, ...(dummy.kode_aset ? { asset_code: dummy.kode_aset } : {}) }));
    clearFieldError("asset_code");
    const nup = await reserveDummyNup(dummy.kode_aset, dummy.label);
    setFormData(p => ({ ...p, NUP: nup }));
  }, [categories, reserveDummyNup, clearFieldError]);

  // GPS PINTAR: reset "fix terbaik" tiap ganti aset (edit) atau simpan-lalu-baru
  // (cameraSavedCount naik) → tiap aset memilih koordinat GPS terakuratnya sendiri.
  useEffect(() => { bestGpsAccuracyRef.current = null; }, [editAsset?.id, cameraSavedCount]);

  // Mode Kamera Penuh untuk aset BARU: standby-kan kategori dummy + NUP otomatis.
  useEffect(() => {
    if (fullCameraOpen && !isEditing && !formData.category) applyDummyCategory();
  }, [fullCameraOpen, isEditing, formData.category, applyDummyCategory]);

  const handleSelectChange = useCallback((f, v) => {
    setFormData(p => ({ ...p, [f]: v }));
    clearFieldError(f);
  }, [clearFieldError]);

  // Switch to the tab holding `fieldName`, then queue a scroll+focus to it.
  const focusFieldError = useCallback((fieldName) => {
    if (!fieldName) return;
    const section = FIELD_SECTION[fieldName] || "basic";
    // The jabatan input only exists in the full form — open it from the quick
    // inventory sheet (parity with the previous setShowFullForm behavior).
    if (fieldName === "pengguna_jabatan") setShowFullForm(true);
    setFormSection(section);
    pendingScrollFieldRef.current = fieldName;
    setErrorScrollNonce(n => n + 1);
  }, []);

  // Scroll the first errored field into view + focus it after the tab switch
  // has rendered. Keyed on the nonce so it re-fires even for same-tab errors.
  useEffect(() => {
    const name = pendingScrollFieldRef.current;
    if (!name) return;
    const t = setTimeout(() => {
      pendingScrollFieldRef.current = null;
      const root = formScrollRef.current || document;
      const el = root.querySelector(`[name="${name}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        try { el.focus({ preventScroll: true }); } catch { /* not focusable */ }
      }
    }, 60);
    return () => clearTimeout(t);
  }, [errorScrollNonce]);

  // Ganti status inventarisasi + bersihkan field turunan yang tidak relevan.
  // Dipakai oleh Select "Status Inventarisasi" DAN tombol segmented di
  // InventoryFieldSheet (mode inventarisasi lapangan).
  const handleInventoryStatusChange = useCallback(v => {
    // Tandai bahwa status dipilih MANUAL → matikan auto-promosi saat simpan agar
    // pilihan (termasuk kembali ke "Belum Diinventarisasi") menetap (lihat
    // handleSubmit). Direset tiap form dibuka untuk aset lain.
    statusDipilihManualRef.current = true;
    setFormData(p => ({
      ...p, inventory_status: v,
      ...(v !== "Tidak Ditemukan" ? { klasifikasi_tidak_ditemukan: "", sub_klasifikasi: "", uraian_tidak_ditemukan: "", tindak_lanjut: "" } : {}),
      ...(v !== "Berlebih" ? { keterangan_berlebih: "", asal_usul_berlebih: "" } : {}),
      ...(v !== "Sengketa" ? { nomor_perkara: "", pihak_bersengketa: "", keterangan_sengketa: "" } : {}),
      ...(v === "Ditemukan" || v === "Belum Diinventarisasi" ? { kronologis: "" } : {})
    }));
  }, []);

  // Ganti klasifikasi "Tidak Ditemukan" + reset sub-klasifikasi turunannya.
  // Dipakai oleh form penuh DAN InventoryFieldSheet.
  const handleKlasifikasiChange = useCallback(v => {
    setFormData(p => ({ ...p, klasifikasi_tidak_ditemukan: v, sub_klasifikasi: "" }));
  }, []);

  // Ganti status stiker + bersihkan foto stiker bila stiker belum terpasang.
  // Dipakai oleh form penuh DAN InventoryFieldSheet.
  const handleStikerStatusChange = useCallback(v => {
    setFormData(p => ({
      ...p, stiker_status: v,
      ...(v !== "Sudah Terpasang" ? { stiker_photo_index: null } : {}),
    }));
  }, []);

  // Pengguna "melekat ke": klik ulang pilihan yang sama = batal pilih;
  // nama jabatan hanya relevan bila melekat ke Jabatan, jenis operasional
  // hanya relevan bila melekat ke Operasional.
  // Dipakai oleh form penuh DAN InventoryFieldSheet.
  const handlePenggunaMelekatChange = useCallback(v => {
    setFormData(p => {
      const next = p.pengguna_melekat_ke === v ? "" : v;
      return {
        ...p,
        pengguna_melekat_ke: next,
        ...(next !== "Jabatan" ? { pengguna_jabatan: "" } : {}),
        ...(next !== "Operasional" ? { operasional_jenis: "" } : {}),
      };
    });
  }, []);

  // Sub-opsi Operasional: klik ulang pilihan yang sama = batal pilih.
  // Dipakai oleh form penuh DAN InventoryFieldSheet.
  const handleOperasionalJenisChange = useCallback(v => {
    setFormData(p => ({ ...p, operasional_jenis: p.operasional_jenis === v ? "" : v }));
  }, []);

  // Unggah dokumen BAST (PDF/gambar, maks 10MB) — hanya mode edit (butuh id).
  // Posture sama dengan unggah dokumen pengesahan (PengesahanDialog).
  const handleBastUpload = useCallback(async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !editId || bastInfo?.terkelola) return;
    const name = (file.name || "").toLowerCase();
    if (!name.endsWith(".pdf") && !/\.(jpe?g|png|webp)$/.test(name)) {
      toast.error("Dokumen BAST harus PDF atau gambar (JPG/PNG/WEBP)");
      return;
    }
    if (file.size > 10 * 1024 * 1024) { toast.error("Ukuran dokumen BAST maksimal 10MB"); return; }
    setBastUploading(true);
    try {
      const uploadData = new FormData();
      uploadData.append("file", file);
      const token = localStorage.getItem("token");
      const r = await axios.post(`${API}/assets/${editId}/bast`, uploadData, {
        headers: {
          "Content-Type": "multipart/form-data",
          Authorization: `Bearer ${token}`,
          ...getAuditHeaders(),
        },
        timeout: 120000,
      });
      setBastInfo({ file_id: r.data?.bast_file_id || "", filename: r.data?.bast_filename || file.name });
      toast.success(`Dokumen BAST "${file.name}" berhasil diunggah`);
    } catch (err) {
      toast.error(getApiError(err, "Gagal mengunggah dokumen BAST"));
    } finally {
      setBastUploading(false);
    }
  }, [editId, bastInfo?.terkelola]);

  const handleBastPreview = useCallback(() => {
    if (!editId) return;
    if (!navigator.onLine) { toast.info("Hubungkan internet untuk memeriksa dan membuka BAST terkini."); return; }
    // Nonce per klik menghindari cache scan lama, termasuk bila BAST direvisi
    // saat form masih terbuka. Server menentukan sumber, bukan ID file klien.
    window.open(authMediaUrl(`${API}/assets/${editId}/bast?v=${Date.now()}`), "_blank", "noopener,noreferrer");
  }, [editId]);

  const openCamera = useCallback(() => cameraInputRef.current?.click(), []);
  const openGallery = useCallback(() => fileInputRef.current?.click(), []);

  // Mode Kamera Penuh butuh getUserMedia (konteks aman/HTTPS). Bila tak
  // didukung (WebView pemerintah tanpa izin kamera / non-HTTPS), fallback ke
  // kamera OS via input file — jangan buntu.
  const cameraSupported = typeof navigator !== "undefined" && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const openFullCamera = useCallback(() => {
    if (cameraSupported) setFullCameraOpen(true);
    else { toast.info("Mode kamera langsung tidak didukung — memakai kamera biasa."); cameraInputRef.current?.click(); }
  }, [cameraSupported]);
  // Callback stabil untuk FullCameraSheet (jaga memo + hindari render berlebih).
  const closeFullCamera = useCallback(() => { setFullCameraOpen(false); setCameraAutoScan(false); }, []);
  // Buka Mode Kamera langsung dalam keadaan memindai QR (edit inventarisasi).
  const openFullCameraScan = useCallback(() => { setCameraAutoScan(true); openFullCamera(); }, [openFullCamera]);
  const cameraSetField = useCallback((name, value) => { setFormData(p => ({ ...p, [name]: value })); clearFieldError(name); }, [clearFieldError]);
  // Pilih kode barang dari panel Edit Info kamera. Aset BARU: NUP dinomori
  // ulang dari urutan lokal bersama untuk kode tsb (sama seperti kategori
  // dummy — aman dari kembar walau aset sebelumnya masih di antrean). Aset
  // LAMA (edit): NUP dipertahankan, sama dengan dropdown kategori form utama.
  // `null` = kembali ke kode bawaan bila kategori dummy tidak ada.
  const pickCategoryToken = useRef(0);
  const cameraPickCategory = useCallback((c) => {
    const kode = c?.kode_aset || (c ? "" : KODE_BARANG_BAWAAN);
    const label = c?.label || "";
    const token = ++pickCategoryToken.current;
    setFormData(p => ({
      ...p, category: label, ...(kode ? { asset_code: kode } : {}),
      ...(!isEditing ? { NUP: "" } : {}),
    }));
    clearFieldError("category"); clearFieldError("asset_code");
    if (isEditing) return;
    reserveDummyNup(kode, label)
      .then(nup => { if (token === pickCategoryToken.current && nup) setFormData(p => ({ ...p, NUP: nup })); })
      .catch(() => {});
  }, [isEditing, reserveDummyNup, clearFieldError]);

  // "Samakan dengan sebelumnya": konteks lokasi/pengguna dari aset terakhir
  // yang disimpan (localStorage 'aman_last_asset_ctx', ditulis saat submit).
  const [lastCtx, setLastCtx] = useState(null);
  useEffect(() => {
    if (!(inventoryMode && isEditing)) return;
    try { setLastCtx(JSON.parse(localStorage.getItem("aman_last_asset_ctx") || "null")); } catch { setLastCtx(null); }
  }, [inventoryMode, isEditing, editAsset?.id]);

  const applyLastCtx = useCallback(() => {
    let ctx = null;
    try { ctx = JSON.parse(localStorage.getItem("aman_last_asset_ctx") || "null"); } catch {}
    if (!ctx) return;
    // Koordinat GPS ikut disalin SECARA CERDAS: hanya bila koordinat form masih
    // kosong (jangan timpa GPS segar/manual) DAN konteks masih baru (aset lama
    // kemungkinan pindah lokasi). Koordinat salinan bersifat sementara — GPS
    // kamera yang akurat akan menggantikannya (bestGpsAccuracyRef=null per aset).
    const salinKoord = bolehSalinKoordinat(ctx, formData.koordinat_latitude, formData.koordinat_longitude, Date.now());
    // Hanya isi field yang masih kosong — jangan pernah menimpa isian pengguna
    setFormData(p => ({
      ...p,
      ...(!p.location && ctx.location ? { location: ctx.location } : {}),
      ...(!p.eselon1 && ctx.eselon1 ? { eselon1: ctx.eselon1 } : {}),
      ...(!p.eselon2 && ctx.eselon2 ? { eselon2: ctx.eselon2 } : {}),
      ...(!p.eselon3 && ctx.eselon3 ? { eselon3: ctx.eselon3 } : {}),
      ...(!p.eselon4 && ctx.eselon4 ? { eselon4: ctx.eselon4 } : {}),
      ...(!p.eselon5 && ctx.eselon5 ? { eselon5: ctx.eselon5 } : {}),
      ...(!p.user && ctx.user ? { user: ctx.user } : {}),
      ...(salinKoord ? { susunanPasangan: null, koordinat_latitude: ctx.koordinat_latitude, koordinat_longitude: ctx.koordinat_longitude } : {}),
    }));
    toast.success(salinKoord ? "Disalin dari aset sebelumnya (termasuk koordinat GPS)" : "Disalin dari aset sebelumnya");
  }, [formData.koordinat_latitude, formData.koordinat_longitude]);

  const handleChecklistChange = useCallback(u => { checklistModifiedRef.current = true; setFormData(p => ({...p, document_checklist: u})); }, []);

  // Kelengkapan mengikuti KODE BARANG: begitu kodefikasinya dipilih, daftar
  // dokumen & peralatan terisi sesuai golongan/bidangnya (tanah → sertifikat,
  // kendaraan → BPKB/STNK, komputer → charger/lisensi). Lihat
  // `lib/kelengkapanBmn` untuk dasar penyusunannya.
  //
  // TIDAK menimpa daftar yang sudah disentuh pengguna (`checklistModifiedRef`):
  // menghapus baris yang sengaja ditambah — atau centang & foto yang sudah
  // diunggah — hanya karena kodenya dikoreksi adalah kehilangan data, bukan
  // kepintaran. `bangunChecklist` pun tetap mempertahankan isi baris yang
  // namanya sama.
  const kodeUntukKelengkapan = formData.asset_code;
  useEffect(() => {
    if (checklistModifiedRef.current) return;
    const nama = rekomendasiKelengkapan(kodeUntukKelengkapan);
    setFormData((p) => {
      const kini = p.document_checklist || [];
      const baru = bangunChecklist(nama, kini);
      // Bandingkan hanya urutan NAMA. Membandingkan objeknya akan selalu
      // "berbeda" (identitas baru tiap panggilan) dan efek ini jadi memicu
      // dirinya sendiri tanpa henti.
      const sama = kini.length === baru.length
        && kini.every((it, i) => it?.name === baru[i]?.name);
      return sama ? p : { ...p, document_checklist: baru };
    });
  }, [kodeUntukKelengkapan]);

  // In edit mode, photo count comes from photoItems. In create mode, from formData.photos
  const rambuAset = kodeRambuTidakBersuar(formData.asset_code);
  const pasangan = usePasanganRambu(rambuAset && isEditing && !isFormLoading && editId === editAsset.id ? {
    id: editId, activity_id: activity?.id, kode_satker: editAsset.kode_satker,
    asset_code: formData.asset_code, NUP: formData.NUP, marker_pin: formData.marker_pin,
    koordinat_latitude: formData.koordinat_latitude, koordinat_longitude: formData.koordinat_longitude,
  } : null, userIdDraf);
  const bersama = susunanBersama(pasangan, formData.susunanPasangan);
  const ubahMarkerRambu = marker_pin => setFormData(prev => {
    const baru = konfigurasiRambu(marker_pin);
    const next = { ...prev, marker_pin };
    if (baru.tiang !== konfigurasiRambu(prev.marker_pin).tiang || baru.gayaFoto !== "rambu" || baru.daun.length !== 1) {
      delete next.susunanPasangan;
    }
    return next;
  });
  const currentPhotoCount = isEditing ? photoItems.length : formData.photos.length;
  const photoSources = useMemo(() => isEditing
    ? photoItems.map(item => ({ key: item, src: sumberFotoItem(item, editAsset?.id, assetVersion), thumbnail: item.thumbnail }))
    : formData.photos.map((src, key) => ({ key, src, thumbnail: src })),
  [isEditing, photoItems, editAsset?.id, assetVersion, formData.photos]);
  // Ringkasan perubahan yang belum disimpan — sumber lencana, banner, sorotan
  // field, autosave draf, dan gerbang dialog keluar. Field yang diisi OTOMATIS
  // (GPS pinjaman, garansi riwayat) tidak dihitung agar dialog tidak muncul
  // pada form yang tak disentuh pengguna.
  const ringkasan = useMemo(() => {
    const kosong = { dirty: false, fields: [], fotoBaru: 0, fotoDihapus: 0, checklist: false };
    if (isFormLoading) return kosong;
    const r = ringkasPerubahan({
      isEditing, formData, original: originalDataRef.current, emptyForm,
      photoItems, photosModified: photosModifiedRef.current, mediaLoaded: mediaLoadedRef.current,
      checklistModified: checklistModifiedRef.current,
      abaikan: garansiOtomatis ? ["garansi_hingga"] : [],
    });
    if (r.dirty && sidikTersimpanRef.current
        && sidikTersimpanRef.current === sidikForm(formData, isEditing ? photoItems : [], checklistModifiedRef.current)) {
      return kosong; // keadaan ini sudah diserahkan ke antrean simpan
    }
    return r;
  }, [isEditing, isFormLoading, formData, photoItems, emptyForm, garansiOtomatis]);
  const ringkasanRef = useRef(ringkasan);
  ringkasanRef.current = ringkasan;

  // Autosave draf (debounce 700 ms). Draf dihapus begitu form kembali bersih.
  useEffect(() => {
    const key = kunciAktif;
    if (drafSiapRef.current !== key) return;
    if (ringkasan.dirty) {
      const rec = bangunRekamanDraf({
        key, userId: userIdDraf, activityId: activity?.id, assetId: editAsset?.id,
        isEditing, formData, original: originalDataRef.current, photoItems,
        photosModified: photosModifiedRef.current, baseVersion: assetVersion,
        checklistModified: checklistModifiedRef.current,
      });
      batalDrafTertunda();
      drafTertundaRef.current = { timer: setTimeout(() => tulisDrafSekarang().catch(() => {}), 300), rec };
      drafAdaRef.current = true;
    } else if (drafAdaRef.current) {
      batalDrafTertunda();
      drafAdaRef.current = false;
      hapusDraf(key).catch(() => { drafGagalRef.current = true; });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ringkasan, kunciAktif]);

  // Halaman disembunyikan / ditutup / di-reload: tulis draf tertunda SEKARANG.
  // Dialog bawaan peramban HANYA bila draf gagal tersimpan (mis. kuota penuh) —
  // satu-satunya keadaan di mana menutup halaman benar-benar menghilangkan data.
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === "hidden") tulisDrafSekarang().catch(() => {}); };
    const onPageHide = () => tulisDrafSekarang().catch(() => {});
    const onBeforeUnload = (e) => {
      tulisDrafSekarang().catch(() => {});
      if (ringkasanRef.current.dirty && (drafGagalRef.current || drafBusyRef.current || drafTertundaRef.current)) {
        e.preventDefault();
        e.returnValue = "Perubahan aset belum disimpan dan draf tidak bisa disimpan di perangkat. Yakin keluar?";
        return e.returnValue;
      }
      return undefined;
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      tulisDrafSekarang().catch(() => {}); // unmount (pindah modul/kegiatan) — jangan hilangkan draf tertunda
    };
  }, [tulisDrafSekarang]);

  // Form aset BARU dibuka lagi setelah ditutup "simpan sebagai draf" /
  // "buang": efek init tak berjalan ulang (editAsset tetap null), jadi periksa
  // draf di sini agar draf yang tersimpan dipulihkan.
  useEffect(() => {
    if (!isOpen || editAsset || drafSiapRef.current === kunciAktif) return undefined;
    return periksaDrafBaruRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // GERBANG KELUAR. Form bersih → langsung keluar tanpa dialog. Ada perubahan
  // → dialog (kecuali pengguna memilih "jangan tanya lagi" untuk sesi ini:
  // draf disimpan diam-diam, cukup toast).
  const [konfirmasiKeluar, setKonfirmasiKeluar] = useState(null); // { aksi }
  const keluarSimpanDraf = useCallback(async (aksi) => {
    try {
      do { await tulisDrafSekarang(); } while (drafTertundaRef.current);
      drafSiapRef.current = null;
      drafAdaRef.current = false;
      aksi?.();
      toast.info("Draf disimpan di perangkat ini — dipulihkan saat aset dibuka lagi", { duration: 3000 });
    } catch { /* keep form and photos open; persistent error already displayed */ }
  }, [tulisDrafSekarang]);
  const formTerlihatRef = useRef(false);
  formTerlihatRef.current = !!(isOpen || alwaysExpanded);
  const mintaKeluar = useCallback((aksi) => {
    if (submitBusyRef.current) { toast.info("Tunggu hingga simpanan aman di perangkat."); return; }
    // Form tertutup (HP) atau bersih → tidak ada yang perlu ditanyakan.
    if (!formTerlihatRef.current || !ringkasanRef.current.dirty) { aksi?.(); return; }
    if (keluarOtomatisSesiIni()) {
      keluarSimpanDraf(aksi);
      return;
    }
    setKonfirmasiKeluar({ aksi });
  }, [keluarSimpanDraf]);
  useEffect(() => {
    if (!closeGuardRef) return undefined;
    closeGuardRef.current = mintaKeluar;
    return () => { if (closeGuardRef.current === mintaKeluar) closeGuardRef.current = null; };
  }, [closeGuardRef, mintaKeluar]);
  // Buang draf dari banner: hapus lalu muat ulang data asli (server/cache).
  const [yakinBuangBanner, setYakinBuangBanner] = useState(false);
  useEffect(() => { setYakinBuangBanner(false); }, [kunciAktif, ringkasan.dirty]);
  const buangDrafBanner = useCallback(() => {
    const key = kunciAktifRef.current;
    batalDrafTertunda();
    drafSiapRef.current = null;
    drafAdaRef.current = false;
    hapusDraf(key).then(() => {
      if (editAsset) { initializedIdRef.current = null; setMuatUlangNonce(n => n + 1); }
      else { resetForm(); drafSiapRef.current = key; setDrafInfo(null); }
      toast.success("Perubahan dibuang");
    }).catch(error => toast.error(error.message));
  }, [batalDrafTertunda, editAsset, resetForm]);

  const [photoToView, setPhotoToView] = useState(null);
  const [photoToDelete, setPhotoToDelete] = useState(null);
  const closePhotoPreview = useCallback(() => setPhotoToView(null), []);
  const requestPhotoDelete = index => {
    if (!isSubmitting && !isFormLoading && photoSources[index]) {
      setPhotoToDelete({ ...photoSources[index], session: sesiAset });
    }
  };


  // INDEKS STRIP → INDEKS FINAL (temuan audit G3). Saat edit LURING, foto
  // server tak dimuat ke strip (mediaLoaded false) padahal backend menyusun
  // final = [foto lama] + [foto baru]; indeks strip yang disimpan mentah
  // membuat sampul/foto-stiker menunjuk FOTO LAMA yang tak terlihat. Offset
  // diterapkan saat pengguna MENGETUK, jadi thumbnail_index/stiker_photo_index
  // selalu indeks final; daring & mode-create offsetnya 0 (perilaku lama utuh).
  const indeksFinal = (i) => keIndeksFinal(
    i, !isEditing || mediaLoadedRef.current, originalDataRef.current?._photoCount);

  const handleImageChange = useCallback(async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    // Dicatat SEBELUM kompresi dimulai — inilah aset yang dimaksud pengguna
    // saat ia memilih berkasnya, bukan aset yang kebetulan terbuka nanti.
    const sesiSaatPilih = sesiAsetRef.current;
    photosModifiedRef.current = true;
    const max = 6;

    // Filter invalid files upfront
    const validFiles = files.filter(file => {
      const galat = galatFotoAset(file);
      if (galat) toast.error(`${file.name} · ${galat}`);
      return !galat;
    });

    if (isEditing) {
      // Edit offline: tambahkan _photoCount server yang belum dimuat ke hitungan.
      const existingUnloaded = mediaLoadedRef.current ? 0 : (originalDataRef.current?._photoCount || 0);
      const cur = photoItems.length + existingUnloaded;
      const allowed = validFiles.slice(0, max - cur);
      if (validFiles.length > allowed.length) toast.error(`Maks ${max} foto`);
      if (!allowed.length) return;

      // Compress + thumbnail in parallel — 10x faster perceived saving
      const toastId = toast.loading(`Mengompresi ${allowed.length} foto...`, { duration: 8000 });
      try {
        const processed = await Promise.all(allowed.map(async (file) => {
          const originalBytes = file.size;
          const compressed = await compressImageFile(file);
          const thumb = await generateThumbnailFromDataUrl(compressed, 100, 0.7);
          const compressedBytes = dataUrlBytes(compressed);
          return { compressed, thumb, originalBytes, compressedBytes };
        }));
        toast.dismiss(toastId);
        const totalOrig = processed.reduce((s, p) => s + p.originalBytes, 0);
        const totalComp = processed.reduce((s, p) => s + p.compressedBytes, 0);
        const savedPct = totalOrig > 0 ? Math.round(((totalOrig - totalComp) / totalOrig) * 100) : 0;
        if (savedPct > 5) toast.success(`Foto dikompresi: hemat ${savedPct}% bandwidth`, { duration: 2500 });

        // PENANDA GERBONG juga di jalur ini. Kompresi enam foto bisa memakan
        // detik-detikan di HP low-end, dan selama penantian itu form bisa sudah
        // berpindah aset (navigasi ◀/▶, simpan-lalu-aset-baru). Bentuk
        // fungsional `prev =>` melindungi dari lost-update, TAPI tidak
        // melindungi dari foto yang mendarat di aset yang KELIRU — `prev`-nya
        // sudah milik aset lain.
        if (fotoNyasar(sesiSaatPilih, sesiAsetRef.current)) {
          toast.error("Foto tidak disimpan — form sudah berpindah aset saat foto diproses");
          return;
        }
        setPhotoItems(prev => [...prev, ...processed.map(p => ({ type: 'new', thumbnail: p.thumb, newData: p.compressed }))]);
        setFormData(p => ({
          ...p,
          photos: [...p.photos, ...processed.map(x => x.compressed)],
          ...(p.inventory_status === "Belum Diinventarisasi" && p.photos.length === 0 ? { inventory_status: "Ditemukan" } : {})
        }));
      } catch (err) {
        toast.dismiss(toastId);
        toast.error(`Gagal memproses foto: ${err.message || err}`);
      }
    } else {
      // Create mode
      const cur = formData.photos.length;
      const allowed = validFiles.slice(0, max - cur);
      if (validFiles.length > allowed.length) toast.error(`Maks ${max} foto`);
      if (!allowed.length) return;

      const toastId = toast.loading(`Mengompresi ${allowed.length} foto...`, { duration: 8000 });
      try {
        const compressedList = await Promise.all(allowed.map((file) => compressImageFile(file)));
        toast.dismiss(toastId);
        // Penanda gerbong — sama alasannya dengan jalur edit di atas. Di mode
        // aset baru justru lebih sering terjadi: "Simpan & Aset Baru" mereset
        // form persis saat kompresi masih berjalan.
        if (fotoNyasar(sesiSaatPilih, sesiAsetRef.current)) {
          toast.error("Foto tidak disimpan — form sudah berpindah aset saat foto diproses");
          return;
        }
        setFormData(p => ({
          ...p,
          photos: [...p.photos, ...compressedList],
          ...(p.inventory_status === "Belum Diinventarisasi" && p.photos.length === 0 ? { inventory_status: "Ditemukan" } : {})
        }));
      } catch (err) {
        toast.dismiss(toastId);
        toast.error(`Gagal memproses foto: ${err.message || err}`);
      }
    }
  }, [isEditing, photoItems.length, formData.photos.length]);

  const removePhoto = useCallback(index => {
    photosModifiedRef.current = true;
    if (isEditing) {
      // Edit mode: remove from photoItems. Perbandingan memakai indeks FINAL:
      // thumbnail_index/stiker_photo_index kini selalu indeks susunan akhir,
      // sedangkan `index` adalah posisi strip — saat luring keduanya berbeda
      // sebesar jumlah foto server yang tak terlihat.
      const idxFinal = keIndeksFinal(
        index, mediaLoadedRef.current, originalDataRef.current?._photoCount);
      setPhotoItems(prev => prev.filter((_, i) => i !== index));
      setFormData(p => {
        const newPhotos = p.photos.filter((_, i) => i !== index);
        let newThumbIdx = p.thumbnail_index;
        let newStikerIdx = p.stiker_photo_index;
        if (idxFinal === p.thumbnail_index) newThumbIdx = 0;
        else if (idxFinal < p.thumbnail_index) newThumbIdx = Math.max(0, p.thumbnail_index - 1);
        if (p.stiker_photo_index !== null) {
          if (idxFinal === p.stiker_photo_index) newStikerIdx = null;
          else if (idxFinal < p.stiker_photo_index) newStikerIdx = p.stiker_photo_index - 1;
        }
        return { ...p, photos: newPhotos, thumbnail_index: newThumbIdx, stiker_photo_index: newStikerIdx };
      });
    } else {
      // Create mode: keep existing behavior
      setFormData(p => {
        const newPhotos = p.photos.filter((_, i) => i !== index);
        let newThumbIdx = p.thumbnail_index;
        let newStikerIdx = p.stiker_photo_index;
        if (index === p.thumbnail_index) newThumbIdx = 0;
        else if (index < p.thumbnail_index) newThumbIdx = Math.max(0, p.thumbnail_index - 1);
        if (p.stiker_photo_index !== null) {
          if (index === p.stiker_photo_index) newStikerIdx = null;
          else if (index < p.stiker_photo_index) newStikerIdx = p.stiker_photo_index - 1;
        }
        return { ...p, photos: newPhotos, thumbnail_index: newThumbIdx, stiker_photo_index: newStikerIdx };
      });
    }
  }, [isEditing]);

  const submitDalamProses = useRef(false);
  const terakhirDiantrekan = useRef(null);
  const prosesSubmit = useCallback(async () => {
    // Tangkap & bersihkan intent navigasi di awal agar tidak tersisa "basi"
    // saat submit gagal validasi (mis. tombol Kamera Penuh ditekan tanpa nama).
    const navIntent = navigationIntentRef.current;
    navigationIntentRef.current = null;
    const kunciSubmit = kunciAktifRef.current;
    const isian = { key: kunciSubmit, formData, foto: photoItemsRef.current, assetVersion };
    const terakhir = terakhirDiantrekan.current;
    const sudahDiantrekan = isEditing && terakhir && terakhir.key === isian.key &&
      terakhir.formData === isian.formData && terakhir.foto === isian.foto &&
      terakhir.assetVersion === isian.assetVersion;
    if (sudahDiantrekan && (!navIntent || navIntent === "camera:stay")) return;

    // Jangan submit saat aset yang sedang ditinjau BELUM selesai dimuat — kalau
    // dipaksa, jalur EDIT (butuh originalDataRef) belum siap dan bisa jatuh ke
    // CREATE lalu MENIMPA aset lama dengan data aset baru sebelumnya.
    if (isFormLoading) { toast.info("Menunggu data aset dimuat…"); return; }
    if (markerBusy) { toast.info("Lengkapi kode warna dan tunggu ikon marker selesai disiapkan…"); return; }

    // === Inline client-side validation ===
    const errs = {};
    if (!formData.asset_code) errs.asset_code = "Kode Aset wajib diisi";
    if (!formData.asset_name) errs.asset_name = "Nama Aset wajib diisi";

    // Validate lat/long: required ONLY once the asset is inventoried
    // (status != "Belum Diinventarisasi"). Uploading a photo alone never
    // forces GPS, so a "Belum Diinventarisasi" asset saves without coordinates.
    const isInventoried = formData.inventory_status && formData.inventory_status !== "Belum Diinventarisasi";
    if (isInventoried && !formData.koordinat_latitude) errs.koordinat_latitude = "Koordinat wajib diisi setelah inventarisasi";
    if (isInventoried && !formData.koordinat_longitude) errs.koordinat_longitude = "Koordinat wajib diisi setelah inventarisasi";

    // Pengguna terstruktur: bila melekat ke Jabatan, nama jabatan wajib diisi.
    if (formData.pengguna_melekat_ke === "Jabatan" && !(formData.pengguna_jabatan || "").trim()) {
      errs.pengguna_jabatan = "Nama jabatan wajib diisi bila pengguna melekat ke Jabatan";
    }

    // Kode register (opsional) harus 32 karakter hex — sama dengan aturan
    // server (/assets/validate). Dicek di klien juga karena alur kamera
    // beruntun melewati round-trip validasi server.
    const kodeReg = String(formData.kode_register || "").trim();
    if (kodeReg && !/^[A-Fa-f0-9]{32}$/.test(kodeReg)) {
      errs.kode_register = `Kode Register harus tepat 32 karakter hex (saat ini ${kodeReg.length} karakter)`;
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setFormErrors([]);
      // Prioritas gulir ke error pertama (urutan wajar dari atas form).
      const order = ["asset_code", "asset_name", "kode_register", "koordinat_latitude", "koordinat_longitude", "pengguna_jabatan"];
      focusFieldError(order.find(f => errs[f]) || Object.keys(errs)[0]);
      toast.error(`Periksa ${Object.keys(errs).length} field yang belum benar`);
      return;
    }

    // Validate (server round-trip) — skip saat offline: simpan langsung masuk
    // antrean dan backend tetap memvalidasi ulang saat tersinkron. Alur kamera
    // beruntun (camera:*) juga melewatinya supaya "Simpan & Baru" instan —
    // create tetap divalidasi server saat antrean tersinkron, dan bentrok NUP
    // dummy sudah ditangani auto-renumber.
    if (navigator.onLine && !(navIntent || "").startsWith("camera:")) {
      try {
        const url = isEditing && editId ? `${API}/assets/validate?exclude_id=${editId}` : `${API}/assets/validate`;
        const dataValidasi = { ...formData };
        delete dataValidasi.susunanPasangan;
        const r = await axios.post(url, dataValidasi);
        if (!r.data.valid) {
          const serverErrors = Array.isArray(r.data.errors) ? r.data.errors : [];
          // Map errors that identify a field → inline; keep the rest as a summary.
          const mapped = {};
          const unmapped = [];
          for (const msg of serverErrors) {
            const field = mapServerErrorToField(msg);
            if (field && !mapped[field]) mapped[field] = msg;
            else unmapped.push(msg);
          }
          setFieldErrors(mapped);
          setFormErrors(unmapped);
          const firstField = serverErrors.map(mapServerErrorToField).find(Boolean);
          if (firstField) {
            focusFieldError(firstField);
          } else {
            // Server hanya mengirim string generik → pertahankan blok ringkasan,
            // tetap gulir ke atas form agar terlihat.
            setFormSection("basic");
            if (formScrollRef.current) formScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
          }
          const total = Object.keys(mapped).length + unmapped.length;
          toast.error(Object.keys(mapped).length > 0 ? `Periksa ${total} field yang belum benar` : "Data tidak valid");
          return;
        }
      } catch { /* allow submission if validation endpoint fails */ }
    }

    setIsSubmitting(true);
    
    try {
      let payload;
      let usePatch = false;
      const susunan = !sudahDiantrekan && perubahanPasangan(pasangan, formData.susunanPasangan);
      const kedua = susunan?.kedua && {
        id: susunan.kedua.id, version: susunan.kedua.version, marker_pin: susunan.kedua.markerPin,
      };
      if (!sudahDiantrekan && formData.susunanPasangan && !susunan) {
        toast.error("Pasangan rambu berubah atau belum dimuat. Periksa kembali susunan daun.");
        return;
      }
      if ([susunan?.utama, kedua?.marker_pin].some(marker => marker?.length > MAKS_JSON_RAMBU)) {
        toast.error("Desain pasangan rambu terlalu besar. Kurangi gambar pada rambu.");
        return;
      }
      const desainRambuBawaan = kodeRambuTidakBersuar(formData.asset_code) && !bacaMarkerRambu(formData.marker_pin)
        ? enkodeRambu(konfigurasiRambu(formData.marker_pin)) : null;

      // Alur kamera beruntun: kompresi lokal saja (tanpa round-trip Tinify per
      // foto) supaya scan/navigasi aset berikutnya tidak menunggu jaringan.
      const cameraFlow = (navIntent || "").startsWith("camera:");

      // Status inventarisasi OTOMATIS (default AKTIF): saat foto + koordinat sudah
      // ada dan status masih default "Belum Diinventarisasi", simpan sebagai
      // "Ditemukan". Dihitung SEKALI di sini lalu hanya diterapkan ke PAYLOAD
      // (bukan ke formData) agar validasi di atas tak berubah timing-nya. Karena
      // hanya naik saat koordinat ADA, aturan "inventarisasi wajib koordinat"
      // tetap terpenuhi.
      // Jika pengguna MEMILIH status secara manual (termasuk mengembalikan ke
      // "Belum Diinventarisasi"), auto-promosi DIMATIKAN agar pilihannya menetap
      // — memperbaiki bug "tak bisa di-revert ke Belum" pada aset ber-foto.
      // Lewat ref, BUKAN state: closure handleSubmit bisa basi — lihat photoItemsRef.
      const fotoSaatIni = photoItemsRef.current;
      const hasPhoto = ((fotoSaatIni?.length || 0) > 0) || (formData.photos || []).some(Boolean);

      // Auto-promosi hanya sah bila sesi INI menambah bukti baru (foto atau
      // koordinat). Tanpa syarat ini, membuka aset lama yang kebetulan sudah
      // ber-foto+koordinat lalu menekan "Update" tanpa mengubah apa pun ikut
      // menaikkan statusnya dari "Belum Diinventarisasi" jadi "Ditemukan" —
      // data resmi berubah tanpa diminta (temuan lapangan). Pada aset BARU
      // semua isian memang baru, jadi syaratnya otomatis terpenuhi.
      const asli = originalDataRef.current;
      const buktiBaru = !isEditing || !asli
        || photosModifiedRef.current
        || String(formData.koordinat_latitude ?? "") !== String(asli.koordinat_latitude ?? "")
        || String(formData.koordinat_longitude ?? "") !== String(asli.koordinat_longitude ?? "");

      const autoStatus = statusInventarisasiOtomatis({
        inventory_status: formData.inventory_status,
        hasPhoto,
        lat: formData.koordinat_latitude,
        lng: formData.koordinat_longitude,
        enabled: autoInventarisasiEnabled() && !statusDipilihManualRef.current && buktiBaru,
      });

      if (isEditing && editId && originalDataRef.current) {
        // === EDIT MODE: Build diff payload — only send changed fields ===
        const orig = originalDataRef.current;
        // Capture latest ref synchronously before asynchronous compression.
        // A camera-only state update must never leave the submit closure stale.
        const photoItemsForPatch = photoItemsRef.current;
        const photosModified = photosModifiedRef.current;
        const mediaLoaded = mediaLoadedRef.current;
        const newPhotosToAdd = [];
        if (photosModified) {
          for (const item of photoItemsRef.current) {
            if (item.type === 'new' && item.newData) {
              newPhotosToAdd.push(await compressOnePhoto(item.newData, { localOnly: cameraFlow }));
            }
          }
          if (newPhotosToAdd.length > 0) toast.info("Mengompres foto baru...", { duration: 2000 });
        }
        let cleanedChecklist;

        // Document checklist: only send if modified
        const checklistModified = checklistModifiedRef.current;
        if (checklistModified) {
          cleanedChecklist = await Promise.all((formData.document_checklist || []).map(async item => {
            // Photos: pass through "__existing__:<idx>" sentinels untouched —
            // the backend will resolve them to the original photo bytes. Only
            // newly added photos (raw data URLs) are compressed.
            const compressedItemPhotos = [];
            for (const photo of (item.photos || [])) {
              if (typeof photo === "string" && photo.startsWith("__existing__:")) {
                compressedItemPhotos.push(photo);
              } else {
                compressedItemPhotos.push(await compressOnePhoto(photo, { localOnly: cameraFlow }));
              }
            }
            // Documents: pass through sentinels untouched. New uploads ship
            // their data URL as before.
            const cleanedDocs = Array.isArray(item.documents) ? item.documents.map(doc => ({
              ...(doc.id ? { id: doc.id } : {}), name: doc.name || "document.pdf",
              data: doc.data || "",
            })) : [];
            return {
              ...(item.id ? { id: item.id } : {}), name: item.name || "", checked: Boolean(item.checked), notes: item.notes || "",
              photos: compressedItemPhotos,
              documents: cleanedDocs,
            };
          }));
        }
        const patch = sudahDiantrekan ? {} : buildAssetPatch({
          formData, original: orig, autoStatus,
          photosModified,
          mediaLoaded, photoItems: photoItemsForPatch,
          compressedNewPhotos: newPhotosToAdd, assetVersion,
          checklistModified, cleanedChecklist,
        });

        if (desainRambuBawaan) patch.marker_pin = desainRambuBawaan;
        if (susunan?.utama) patch.marker_pin = susunan.utama;

        // Tanpa perubahan: berhenti — KECUALI ini aksi navigasi Kamera Penuh,
        // supaya surveyor tetap bisa berpindah antar aset tersimpan meski tak
        // ada yang diedit (PATCH kosong = no-op di backend).
        if (Object.keys(patch).length === 0 && !kedua && !navIntent) {
          setIsSubmitting(false);
          return;
        }

        if (susunan && !(await pasanganMasihSama(pasangan, assetVersion))) {
          toast.error("Data rambu berubah. Buka kembali kedua aset untuk meninjau susunannya.");
          return;
        }
        payload = patch;
        usePatch = true;

      } else {
        // === CREATE MODE: Full payload as before ===
        if (!cameraFlow) toast.info("Mengompres foto...", { duration: 2000 });
        const compressedPhotos = await compressPhotos(formData.photos, { localOnly: cameraFlow });
        const coverIdx = formData.thumbnail_index || 0;
        const coverPhoto = compressedPhotos[coverIdx] || compressedPhotos[0] || null;

        const cleanedChecklist = await Promise.all((formData.document_checklist || []).map(async item => ({
          ...(item.id ? { id: item.id } : {}), name: item.name || '', checked: Boolean(item.checked), notes: item.notes || '',
          photos: await compressPhotos(item.photos || []),
          documents: Array.isArray(item.documents) ? item.documents.map(doc => ({ ...(doc.id ? { id: doc.id } : {}), name: doc.name || 'document.pdf', data: doc.data || '' })) : []
        })));

        payload = {
          ...formData, inventory_status: autoStatus, photo: coverPhoto, photos: compressedPhotos, document_checklist: cleanedChecklist,
        };
        delete payload.susunanPasangan;
        if (isNonKontrak(payload.jenis_dokumen_pengadaan)) payload.nomor_kontrak = "";
        if (desainRambuBawaan) payload.marker_pin = desainRambuBawaan;
      }

      // Check payload size
      const payloadSizeMB = JSON.stringify(payload).length / 1024 / 1024;
      if (payloadSizeMB > 14) {
        toast.error(`Ukuran data terlalu besar (${payloadSizeMB.toFixed(1)}MB). Kurangi jumlah foto.`);
        setIsSubmitting(false);
        return;
      }
      
      // Simpan konteks untuk "Salin dari aset sebelumnya": lokasi/pengguna +
      // KOORDINAT GPS + timestamp (ts). Koordinat dipakai sebagai titik awal
      // cerdas untuk aset berikutnya yang berdekatan; ts menjaga agar salinan
      // koordinat hanya dipakai saat konteks masih baru (lihat salinKonteks).
      try {
        const ctx = {};
        for (const k of ["location", "eselon1", "eselon2", "eselon3",
                         "eselon4", "eselon5", "user"]) {
          if (formData[k]) ctx[k] = formData[k];
        }
        if (formData.koordinat_latitude && formData.koordinat_longitude) {
          ctx.koordinat_latitude = formData.koordinat_latitude;
          ctx.koordinat_longitude = formData.koordinat_longitude;
        }
        if (Object.keys(ctx).length > 0) {
          ctx.ts = Date.now();
          localStorage.setItem("aman_last_asset_ctx", JSON.stringify(ctx));
        }
      } catch {}

      // Optimistic mode: pass payload to parent, close immediately
      if (onOptimisticSubmit || onSaveAndNavigate) {
        const navDirection = navIntent;
        const asalEdit = isEditing ? { baseVersion: assetVersion, ...(kedua ? { pasanganRambu: kedua } : {}),
          baseValues: usePatch ? dasarGabungPatch(payload, originalDataRef.current) : null } : undefined;
        // Muatan kini dipegang antrean simpan persisten — draf tak diperlukan.
        const sidikSubmit = sidikForm(formData, isEditing ? photoItemsRef.current : [], checklistModifiedRef.current);
        const mulaiSimpan = Date.now();
        const selesai = () => {
          if (usePatch && Object.keys(payload).length === 0 && !kedua) return;
          terakhirDiantrekan.current = isian;
          return selesaikanDrafRef.current(kunciSubmit, sidikSubmit, mulaiSimpan);
        };

        // Kamera Penuh — simpan lalu SIAPKAN ASET BARU (tetap di kamera):
        // form direset ke aset baru (kategori dummy + NUP baru via effect).
        if (navDirection === "camera:new") {
          if (onOptimisticSubmit) { await onOptimisticSubmit(payload, isEditing, editId, usePatch, asalEdit); await selesai(); }
          setCameraSavedCount(c => c + 1);
          if (isEditing) {
            // Sedang meninjau aset lama: minta induk melepas editAsset agar form
            // benar-benar kembali ke mode "aset baru" (hindari editId/isEditing
            // desync). Effect dummy akan mengisi kategori & NUP.
            onExitToNewAsset?.();
          } else {
            resetForm(); // effect dummy mengisi kategori & NUP untuk aset berikutnya
          }
          toast.success("Aset tersimpan — siap foto aset baru");
          setIsSubmitting(false);
          return;
        }
        // Kamera Penuh — simpan lalu TINJAU aset tersimpan sebelumnya (edit).
        if (navDirection === "camera:review") {
          if (onCameraReviewSaved) { await onCameraReviewSaved(payload, isEditing, editId, usePatch, false, asalEdit); await selesai(); setCameraSavedCount(c => c + 1); }
          else if (onOptimisticSubmit) { await onOptimisticSubmit(payload, isEditing, editId, usePatch, asalEdit); await selesai(); resetForm(); onClose?.(); }
          setIsSubmitting(false);
          return;
        }

        if (navDirection && onSaveAndNavigate) {
          await onSaveAndNavigate(payload, isEditing, editId, navDirection, usePatch, asalEdit);
          await selesai();
          // Don't call resetForm() here — onSaveAndNavigate is async (awaits lockAsset),
          // so resetForm would clear the form BEFORE the next asset is set.
          // The useEffect will handle reset when editAsset changes to the next row.
          setIsSubmitting(false);
          return;
        }

        if (onOptimisticSubmit) {
          await onOptimisticSubmit(payload, isEditing, editId, usePatch, asalEdit);
          await selesai();
          resetForm();
          onClose?.();
          setIsSubmitting(false);
          return;
        }
      }
      
      if (isEditing && editId) {
        const auditHeaders = { ...getAuditHeaders(), "If-Match": String(assetVersion) };
        if (usePatch) {
          if (Object.keys(payload).length) {
            await axiosLargeUpload.patch(`${API}/assets/${editId}`, payload, { headers: auditHeaders });
          }
          if (kedua) {
            await axiosLargeUpload.patch(`${API}/assets/${kedua.id}`, { marker_pin: kedua.marker_pin },
              { headers: { ...auditHeaders, "If-Match": String(kedua.version) } });
          }
        } else {
          await axiosLargeUpload.put(`${API}/assets/${editId}`, payload, { headers: auditHeaders });
        }
        toast.success("Aset diupdate");
      } else {
        await axiosLargeUpload.post(`${API}/assets`, payload, { headers: getAuditHeaders() });
        toast.success("Aset ditambahkan");
      }
      await selesaikanDrafRef.current(kunciSubmit, null);
      resetForm();
      onSubmitSuccess?.();
      onClose?.();
    } catch (err) {
      let errorMsg = "Gagal menyimpan";
      if (err.response?.data?.detail) {
        errorMsg = getApiError(err, errorMsg);
      }
      else if (err.code === 'ECONNABORTED') errorMsg = "Koneksi timeout. Coba kurangi ukuran file.";
      toast.error(errorMsg);
    } finally { setIsSubmitting(false); }
  }, [formData, pasangan, isEditing, editId, assetVersion, isFormLoading, markerBusy, resetForm, onSubmitSuccess, onOptimisticSubmit, onSaveAndNavigate, onCameraReviewSaved, onExitToNewAsset, onClose, focusFieldError]);

  const handleSubmit = useCallback(async e => {
    e.preventDefault();
    if (submitDalamProses.current) return;
    submitDalamProses.current = true;
    try { await prosesSubmit(); }
    finally { submitDalamProses.current = false; }
  }, [prosesSubmit]);

  // — Aksi alur beruntun Mode Kamera Penuh (semua lewat handleSubmit agar
  //   validasi + kompresi + payload tetap konsisten) —
  // Guard sinkron: cegah ketuk ganda cepat yang bisa meng-enqueue 2 aset kembar
  // (isSubmitting berbasis state tidak cukup cepat untuk balapan tap).
  const cameraSubmitBusyRef = useRef(false);
  const submitWithIntent = useCallback((intent) => {
    if (cameraSubmitBusyRef.current) return;
    cameraSubmitBusyRef.current = true;
    navigationIntentRef.current = intent;
    Promise.resolve(handleSubmit({ preventDefault: () => {} }))
      .finally(() => { cameraSubmitBusyRef.current = false; });
  }, [handleSubmit]);
  const cameraSaveAndNew = useCallback(() => submitWithIntent("camera:new"), [submitWithIntent]);
  // ◀ Sebelumnya di Mode Kamera Penuh (aset baru): kalau SUDAH ada foto, nama
  // pasti terisi (rana terkunci sampai nama diisi) → simpan lalu tinjau. Kalau
  // BELUM ada foto, langsung tinjau aset sebelumnya TANPA validasi/simpan
  // (mencegah error "wajib isi" yang membuat tombol tak bisa berpindah).
  const cameraReviewSaved = useCallback(() => {
    if (!isEditing && (formData.photos?.length || 0) === 0) {
      onCameraReviewSaved?.(null, isEditing, editId, false, true); // navigateOnly
    } else {
      submitWithIntent("camera:review");
    }
  }, [submitWithIntent, onCameraReviewSaved, isEditing, editId, formData.photos]);
  const cameraNavigate = useCallback((dir) => submitWithIntent(dir), [submitWithIntent]); // 'prev' | 'next'
  // Scan QR dari Mode Kamera: simpan perubahan aset saat ini dulu (jalur sama
  // dengan navigasi), lalu induk mencari & membuka aset hasil scan.
  const cameraScanAsset = useCallback((code) => submitWithIntent(`camera:scan:${code}`), [submitWithIntent]);
  // Simpan aset saat ini TANPA berpindah (form & kamera tetap di aset ini) —
  // dipakai tombol "Simpan & Scan" sebelum scanner dibuka lagi.
  const cameraSaveStay = useCallback(() => submitWithIntent("camera:stay"), [submitWithIntent]);

  // Tampilan eksklusif inventarisasi lapangan menggantikan seluruh body form.
  const sheetMode = inventoryMode && isEditing && !showFullForm;

  // "Simpan & Lanjut" bermakna bila masih ada aset berikutnya DI daftar, ATAU
  // masih ada halaman berikutnya yang bisa dimuat (hasMoreToLoad) — sehingga
  // menyimpan baris terakhir yang dimuat tetap melanjutkan ritme ke halaman
  // berikutnya (pemanggil memuatnya lalu membuka aset pertamanya).
  // Guard ini identik dengan onClick tombol submit form penuh di bawah.
  const canSaveNext = isEditing && !!onSaveAndNavigate && assetIndex >= 0
    && (assetIndex < totalAssetsInView - 1 || hasMoreToLoad);
  const queueNextIntent = useCallback(() => {
    if (isEditing && onSaveAndNavigate && assetIndex >= 0
        && (assetIndex < totalAssetsInView - 1 || hasMoreToLoad)) {
      navigationIntentRef.current = 'next';
    }
  }, [isEditing, onSaveAndNavigate, assetIndex, totalAssetsInView, hasMoreToLoad]);

  const filteredCategories = useMemo(() => {
    const cats = Array.isArray(categories) ? categories : [];
    if (!categorySearch) return cats.slice(0, 200);
    const s = categorySearch.toLowerCase();
    return cats.filter(c => (c.label||'').toLowerCase().includes(s) || (c.kode_aset||'').toLowerCase().includes(s)).slice(0, 200);
  }, [categories, categorySearch]);

  // Inline error helpers: red border on the input + a small helper line under it.
  const fieldErrCls = (name) => fieldErrors[name] ? " border-red-500 dark:border-red-500 focus-visible:ring-red-500" : "";
  const renderFieldError = (name) => fieldErrors[name] ? (
    <p className="text-[11px] text-red-600 dark:text-red-400 mt-0.5" data-testid={`field-error-${name}`}>{fieldErrors[name]}</p>
  ) : null;

  return (
    <>
      {isOpen && !alwaysExpanded && <div className="fixed inset-0 bg-black/40 z-30 lg:hidden" onClick={() => mintaKeluar(onClose)} />}

      {konfirmasiKeluar && (
        <KonfirmasiKeluarForm
          ringkasan={teksPerubahan(ringkasan, 6)}
          busy={isSubmitting || isFormLoading}
          onLanjut={() => setKonfirmasiKeluar(null)}
          onSimpan={() => { setKonfirmasiKeluar(null); handleSubmit({ preventDefault: () => {} }); }}
          onKeluarDraf={(jangan) => {
            if (jangan) setKeluarOtomatisSesiIni(true);
            const { aksi } = konfirmasiKeluar;
            setKonfirmasiKeluar(null);
            keluarSimpanDraf(aksi);
          }}
          onBuang={async () => {
            const { aksi } = konfirmasiKeluar;
            const key = kunciAktifRef.current;
            setKonfirmasiKeluar(null);
            batalDrafTertunda();
            drafSiapRef.current = null;
            drafAdaRef.current = false;
            try { await hapusDraf(key); aksi?.(); }
            catch (error) { toast.error(error.message); }
          }}
        />
      )}

      {/* Dialog pilihan saat Tambah Aset Baru di mode inventarisasi */}
      {cameraPromptOpen && createPortal(
        <div className="fixed inset-0 z-[115] bg-black/60 flex items-center justify-center p-6" data-testid="camera-choice-dialog">
          <div className="bg-card rounded-2xl p-5 w-full max-w-sm space-y-3 shadow-2xl">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-teal-700 flex items-center justify-center flex-shrink-0">
                <Camera className="w-5 h-5 text-white" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-foreground">Masuk Mode Kamera Penuh?</h3>
                <p className="text-[11px] text-muted-foreground">Kamera fullscreen dengan jam & GPS live, info aset, edit info, dan hapus foto — tanpa keluar dari kamera.</p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2">
              <button type="button" data-testid="camera-choice-full"
                onClick={() => { setCameraPromptOpen(false); openFullCamera(); }}
                className="h-11 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors">
                <Camera className="w-4 h-4" />Mode Kamera Penuh
              </button>
              <button type="button" data-testid="camera-choice-form"
                onClick={() => setCameraPromptOpen(false)}
                className="h-11 rounded-lg border border-border bg-background text-foreground/80 hover:bg-accent text-sm font-medium transition-colors">
                Isi Form Biasa
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {isOpen && photoToView?.session === sesiAset && (
        <PhotoPreview key={sesiAset} photos={photoSources} initialIndex={Math.max(0, photoSources.findIndex(p => p.key === photoToView.key))}
          onClose={closePhotoPreview} onRequestDelete={requestPhotoDelete} busy={isSubmitting || isFormLoading} />
      )}
      {isOpen && photoToDelete?.session === sesiAset && (
        <ConfirmPhotoDelete src={photoToDelete.src} busy={isSubmitting || isFormLoading}
          description="Foto dikeluarkan dari isian ini. Perubahan diterapkan saat Anda menyimpan aset."
          onCancel={() => setPhotoToDelete(null)} onConfirm={() => {
            if (isSubmitting || isFormLoading || photoToDelete.session !== sesiAsetRef.current) return;
            const index = photoSources.findIndex(p => p.key === photoToDelete.key);
            if (index >= 0) removePhoto(index);
            setPhotoToDelete(null);
          }} />
      )}

      {/* Mode Kamera Penuh ala Timemark */}
      {fullCameraOpen && (
        <FullCameraSheet
          formData={formData}
          photos={photoSources.map(p => p.src)}
          thumbnails={photoSources.map(p => p.thumbnail)}
          isEditing={isEditing}
          assetIndex={assetIndex}
          totalAssetsInView={totalAssetsInView}
          hasMoreToLoad={hasMoreToLoad}
          savedCount={cameraSavedCount}
          sesiAset={sesiAset}
          busy={isSubmitting || isFormLoading}
          preparing={isFormLoading || isSubmitting || (!isEditing && !!formData.category && !formData.NUP)}
          onClose={closeFullCamera}
          onCapture={addCameraPhoto}
          onRemovePhoto={removePhoto}
          onSetField={cameraSetField}
          categories={categories || []}
          onPickCategory={cameraPickCategory}
          onGpsFix={handleCameraGpsFix}
          onSaveAndNew={cameraSaveAndNew}
          onReviewSaved={onCameraReviewSaved ? cameraReviewSaved : undefined}
          onNavigate={cameraNavigate}
          onScanAsset={isEditing && inventoryMode && onSaveAndNavigate ? cameraScanAsset : undefined}
          onSaveAndScanNext={isEditing && inventoryMode && onSaveAndNavigate ? cameraSaveStay : undefined}
          autoScan={cameraAutoScan}
        />
      )}
      {ringkasan.fields.length > 0 && (
        <style>{`${ringkasan.fields.map(k => `[data-asset-form] [name="${k}"]`).join(",")}{border-color:#f59e0b !important;box-shadow:inset 3px 0 0 #f59e0b !important}`}</style>
      )}
      <aside
        data-asset-form=""
        className={`${alwaysExpanded ? 'translate-x-0' : (isOpen ? "translate-x-0" : "-translate-x-full")} ${alwaysExpanded ? 'relative w-full' : 'fixed lg:relative inset-y-0 left-0 z-40 lg:z-auto w-[85vw] sm:w-80 xl:w-96'} bg-card border-r border-border transition-transform duration-300 print:hidden shadow-2xl lg:shadow-none flex flex-col overflow-hidden h-full`}
      >
        {/* Header */}
        {/* Kepala RINGKAS satu baris: identitas aset (kode · NUP · nama) +
            tombol aksi. Mode inventarisasi cepat tak lagi punya kepala
            identitas kedua — semuanya di sini agar ruang isian maksimal. */}
        <div className={`px-2 py-1 border-b-2 flex items-center gap-1.5 flex-shrink-0 ${isEditing ? "bg-amber-50 dark:bg-amber-900/20 border-amber-300 dark:border-amber-700" : "bg-blue-50 dark:bg-blue-900/20 border-blue-300 dark:border-blue-700"}`} data-testid="asset-form-header">
          {/* Tanpa ikon persegi: warna kepala (kuning = edit, biru = baru)
              sudah membedakan mode, dan lebarnya lebih berguna untuk kode aset. */}
          <div className="min-w-0 flex-1 pl-1">
            {isEditing ? (
              <>
                <h2 className="flex items-center gap-1 min-w-0 text-amber-900 dark:text-amber-300" title="Edit Aset">
                  <span className="sr-only">Edit Aset </span>
                  {ringkasan.dirty && (
                    <span className="w-2 h-2 shrink-0 rounded-full bg-red-500 animate-pulse" title="Belum disimpan" data-testid="asset-form-dirty-badge">
                      <span className="sr-only">Belum disimpan</span>
                    </span>
                  )}
                  {/* Kode aset = identitas utama → tak pernah dipotong. */}
                  <span className="font-mono font-bold text-sm whitespace-nowrap">{formData.asset_code || "—"}</span>
                </h2>
                <p className="flex items-center gap-1 min-w-0 text-[11px] leading-tight text-amber-800/80 dark:text-amber-300/80">
                  {formData.NUP && <span className="shrink-0 rounded bg-amber-200/70 dark:bg-amber-800/50 px-1 text-[10px] font-semibold text-amber-900 dark:text-amber-200">NUP {formData.NUP}</span>}
                  {sheetMode && assetIndex >= 0 && totalAssetsInView > 0 && (
                    <span className="shrink-0 text-[10px] font-semibold tabular-nums" title="Urutan aset di daftar">{assetIndex + 1}/{totalAssetsInView}</span>
                  )}
                  <span className="truncate" data-testid="asset-form-header-nama">{formData.asset_name || "—"}</span>
                </p>
              </>
            ) : (
              <h2 className="flex items-center gap-1.5 font-bold text-sm text-blue-900 dark:text-blue-300 min-w-0">
                {ringkasan.dirty
                  ? <span className="w-2 h-2 shrink-0 rounded-full bg-red-500 animate-pulse" title="Belum disimpan" data-testid="asset-form-dirty-badge"><span className="sr-only">Belum disimpan</span></span>
                  : <Plus className="w-4 h-4 shrink-0" />}
                <span className="truncate">Tambah Aset Baru</span>
              </h2>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            {isEditing && onOpenKartu && (
              <Button
                type="button" variant="ghost" size="sm"
                className="h-7 gap-1 px-2 text-[10px] text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 hover:text-emerald-800 dark:hover:bg-emerald-900/40 dark:hover:text-emerald-300"
                onClick={() => onOpenKartu({
                  kode_register: formData.kode_register,
                  asset_code: formData.asset_code,
                  NUP: formData.NUP,
                  asset_name: formData.asset_name,
                })}
                title="Riwayat pengesahan aset ini lintas kegiatan"
                data-testid="asset-form-kartu-btn"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Kartu</span>
              </Button>
            )}
            {isEditing && onOpenTimeline && editAsset?.id && (
              <Button
                type="button" variant="ghost" size="sm"
                className="h-7 gap-1 px-2 text-[10px] text-violet-700 dark:text-violet-400 hover:bg-violet-100 hover:text-violet-800 dark:hover:bg-violet-900/40 dark:hover:text-violet-300"
                onClick={() => onOpenTimeline(editAsset.id)}
                title="Timeline perlakuan aset ini lintas modul"
                data-testid="asset-form-timeline-btn"
              >
                <History className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Timeline</span>
              </Button>
            )}
            {isEditing && onOpenLokasiDenah && editAsset?.id && (
              <Button
                type="button" variant="ghost" size="sm"
                className="h-7 gap-1 px-2 text-[10px] text-teal-700 dark:text-teal-400 hover:bg-teal-100 hover:text-teal-800 dark:hover:bg-teal-900/40 dark:hover:text-teal-300"
                disabled={isFormLoading || isSubmitting}
                onClick={() => {
                  const id = editAsset.id;
                  onOpenLokasiDenah(id, formData.asset_name || editAsset.asset_name, {
                    version: assetVersion,
                    koordinat_latitude: formData.koordinat_latitude,
                    koordinat_longitude: formData.koordinat_longitude,
                    onSaved: (aset) => {
                      if (asetDenahAktifRef.current !== id) return;
                      // Koordinat baru dikomit; lokasi manual termasuk draft
                      // yang belum disimpan tetap milik petugas.
                      const lokasi = { koordinat_latitude: aset.koordinat_latitude,
                        koordinat_longitude: aset.koordinat_longitude };
                      setInfoDenahAset(aset);
                      setFormData(p => ({ ...p, ...lokasi, susunanPasangan: null }));
                      originalDataRef.current = { ...originalDataRef.current, ...lokasi };
                      setAssetVersion(aset.version);
                    },
                  });
                }}
                title="Tempatkan aset ini pada ruangan di denah"
                data-testid="asset-form-denah-btn"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Denah</span>
              </Button>
            )}
            {!alwaysExpanded && <Button variant="ghost" size="sm" className="lg:hidden h-7 w-7 p-0" aria-label="Tutup form aset" data-testid="asset-form-close" onClick={() => mintaKeluar(onClose)}><X className="w-4 h-4" /></Button>}
          </div>
        </div>

        {/* Tabs — disembunyikan pada mode inventarisasi lapangan (sheet) */}
        {!sheetMode && <div className="flex border-b border-border bg-muted flex-shrink-0">
          {[
            { key: "basic", label: "Info Dasar", icon: Package },
            { key: "procurement", label: "Pengadaan", icon: Briefcase },
            { key: "documents", label: "Dokumen", icon: ShieldCheck }
          ].map(t => (
            <button key={t.key} type="button" onClick={() => setFormSection(t.key)}
              aria-label={t.label} aria-pressed={formSection === t.key}
              className={`flex-1 flex items-center justify-center gap-1 py-1 text-xs font-medium border-b-2 ${
                formSection === t.key ? 'border-teal-700 text-blue-700 bg-card' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <t.icon className="w-3.5 h-3.5" /><span className="hidden sm:inline">{t.label}</span>
            </button>
          ))}
        </div>}

        {/* Loading Skeleton */}
        {isFormLoading && (
          <div className="flex-1 overflow-y-auto p-3 space-y-3 animate-pulse" data-testid="form-loading-skeleton">
            <div className="space-y-1.5">
              <div className="h-3 w-20 bg-muted rounded" />
              <div className="h-8 bg-muted rounded" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5"><div className="h-3 w-12 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
              <div className="space-y-1.5"><div className="h-3 w-24 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
            </div>
            <div className="space-y-1.5"><div className="h-3 w-20 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
            <div className="space-y-1.5"><div className="h-3 w-16 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5"><div className="h-3 w-10 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
              <div className="space-y-1.5"><div className="h-3 w-10 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
            </div>
            <div className="space-y-1.5"><div className="h-3 w-24 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
            <div className="space-y-1.5"><div className="h-3 w-12 bg-muted rounded" /><div className="h-8 bg-muted rounded" /></div>
            <div className="flex gap-1.5 pt-2">
              <div className="w-14 h-14 bg-muted rounded" />
              <div className="w-14 h-14 bg-muted rounded" />
              <div className="w-14 h-14 bg-muted rounded border-2 border-dashed border-muted-foreground/20" />
            </div>
            <div className="flex items-center justify-center gap-2 pt-4 text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span className="text-xs">Memuat data aset...</span>
            </div>
          </div>
        )}

        {/* Errors */}
        {!isFormLoading && formErrors.length > 0 && (
          <div className="mx-3 mt-2 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg p-2 flex-shrink-0">
            <p className="text-xs font-medium text-red-700 dark:text-red-400 mb-1">Validasi gagal:</p>
            {formErrors.map((e, i) => <p key={i} className="text-[11px] text-red-600 dark:text-red-400">{e}</p>)}
          </div>
        )}

        {/* Status ringkas SATU baris (draf belum disimpan, cache luring,
            selisih/absen SIMAN) — rincian dibuka dengan satu ketuk. */}
        {!isFormLoading && <StripStatusForm key={editAsset?.id || "baru"} items={[
          ringkasan.dirty && {
            key: "draf", nada: "amber", utama: true, testId: "draf-banner",
            buka: !!drafInfo?.versiBerubah,
            ringkas: `Belum disimpan${drafInfo ? " (draf dipulihkan)" : ""}: ${teksPerubahan(ringkasan, 3)}`,
            rinci: (
              <div className="text-[11px] leading-snug text-amber-800 dark:text-amber-200" data-testid="draf-rinci">
                <p><b>Belum disimpan</b>{drafInfo ? ` · draf dipulihkan (${new Date(drafInfo.updatedAt).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })})` : ""}: {teksPerubahan(ringkasan, 20)}.</p>
                <p className="text-[10px] opacity-90">Tersimpan otomatis sebagai draf di perangkat ini — tekan Simpan/Update untuk mengirim ke server.</p>
                {drafInfo?.versiBerubah && (
                  <p className="text-[10px] text-red-700 dark:text-red-300 mt-0.5" data-testid="draf-banner-versi">
                    Data server berubah sejak draf dibuat{drafInfo.bentrok?.length ? ` (juga diubah di server: ${drafInfo.bentrok.map(labelField).join(", ")})` : ""}; susunan foto lama tidak diubah. Periksa sebelum menyimpan.
                  </p>
                )}
                {!drafInfo?.versiBerubah && <button type="button" onClick={unduhCadanganDraf} className="text-xs underline mr-3" data-testid="draft-download">Unduh cadangan isian</button>}
                <button type="button" data-testid="draf-banner-buang"
                  onClick={() => { if (yakinBuangBanner) buangDrafBanner(); else setYakinBuangBanner(true); }}
                  className="inline-flex items-center text-[11px] font-medium underline text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300">
                  {yakinBuangBanner ? "Ketuk lagi untuk membuang perubahan" : "Buang perubahan"}
                </button>
              </div>
            ),
          },
          isEditing && offlineNotice && {
            key: "luring", nada: "amber", testId: "offline-form-notice", ringkas: "Luring",
            rinci: (
              <p className="flex items-start gap-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-300">
                <CloudOff className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                Data dimuat dari cache offline — foto &amp; checklist penuh tidak tersedia sampai online. Perubahan tetap bisa disimpan dan akan disinkronkan otomatis.
              </p>
            ),
          },
          /* Sinkronisasi SIMAN V2: rincian + arah sinkron; tindakan "terapkan"
             ada di Pelaporan › Sinkronisasi SIMAN agar tak bentrok dgn draf. */
          isEditing && editAsset?.siman?.status === "selisih" && {
            key: "siman", nada: "amber", testId: "siman-form-banner",
            ringkas: `≠ SIMAN ${(editAsset.siman.selisih || []).length}`,
            rinci: (
              <div className="text-amber-700 dark:text-amber-300">
                <p className="text-[11px] font-semibold">≠ SIMAN — {(editAsset.siman.selisih || []).length} field berbeda dengan data SIMAN V2</p>
                <ul className="mt-0.5 space-y-0.5">
                  {(editAsset.siman.selisih || []).slice(0, 6).map((sel) => (
                    <li key={sel.field} className="text-[10px] leading-snug opacity-90">
                      {sel.label}: <span className="line-through opacity-70">{sel.aman || "(kosong)"}</span> → <b>{sel.siman || "(kosong)"}</b>
                    </li>
                  ))}
                  {(editAsset.siman.selisih || []).length > 6 && (
                    <li className="text-[10px] opacity-70">… dan {(editAsset.siman.selisih || []).length - 6} field lain</li>
                  )}
                </ul>
                <p className="text-[10px] mt-1 opacity-80">
                  Sinkronkan lewat menu <b>Pelaporan › Sinkronisasi SIMAN V2</b> (nilai SIMAN = data valid), atau perbaiki manual di form ini.
                </p>
              </div>
            ),
          },
          isEditing && editAsset?.siman?.status === "tidak_di_siman" && {
            key: "siman-hilang", nada: "red", testId: "siman-form-banner-hilang", ringkas: "Tak di SIMAN",
            rinci: (
              <div className="text-red-700 dark:text-red-300">
                <p className="text-[11px] font-semibold">Tidak ditemukan di SIMAN V2 (impor {String(editAsset.siman.diperiksa_pada || "").slice(0, 10)})</p>
                <p className="text-[10px] mt-0.5 opacity-80">Periksa: aset belum tercatat di SIMAN, sudah dihapuskan, atau kode barang/NUP-nya berubah (reklasifikasi).</p>
              </div>
            ),
          },
        ].filter(Boolean)} />}

        {/* Mode inventarisasi lapangan — sheet eksklusif menggantikan body form.
            Dirender di dalam <form onSubmit={handleSubmit}> agar tombol submit
            sheet memakai jalur simpan/validasi yang sama persis. */}
        {!isFormLoading && sheetMode && (
          <form onSubmit={handleSubmit} className="flex-1 flex flex-col overflow-hidden min-h-0">
          <fieldset disabled={isSubmitting} className="contents">
            <InventoryFieldSheet
              formData={formData}
              photoItems={photoItems}
              photoCount={currentPhotoCount}
              onOpenPhoto={index => setPhotoToView({ key: photoSources[index]?.key, session: sesiAset })}
              onRemovePhoto={requestPhotoDelete}
              isSubmitting={isSubmitting}
              gpsLoading={gpsLoading}
              lastCtx={lastCtx}
              canSaveNext={canSaveNext}
              onInputChange={handleInputChange}
              onInventoryStatusChange={handleInventoryStatusChange}
              onConditionChange={v => handleSelectChange("condition", v)}
              onKlasifikasiChange={handleKlasifikasiChange}
              onSubKlasifikasiChange={v => handleSelectChange("sub_klasifikasi", v)}
              onStikerStatusChange={handleStikerStatusChange}
              onStikerUkuranChange={v => handleSelectChange("stiker_ukuran", v)}
              onPenggunaMelekatChange={handlePenggunaMelekatChange}
              onOperasionalJenisChange={handleOperasionalJenisChange}
              onOpenCamera={openCamera}
              onOpenFullCamera={openFullCamera}
              onOpenFullCameraScan={openFullCameraScan}
              onOpenGallery={openGallery}
              onFetchGPS={fetchGPS}
              onApplyLastCtx={applyLastCtx}
              onQueueNextIntent={queueNextIntent}
              onShowFullForm={() => setShowFullForm(true)}
              onClose={() => mintaKeluar(() => { resetForm(); onClose?.(); })}
            />
            <input ref={fileInputRef} type="file" accept="image/*" multiple onChange={handleImageChange} className="hidden" />
            <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" onChange={handleImageChange} className="hidden" />
          </fieldset>
          </form>
        )}

        {/* Form */}
        {!isFormLoading && !sheetMode && <div ref={formScrollRef} className="flex-1 overflow-y-auto">
          <form onSubmit={handleSubmit} className="p-3 space-y-2.5">
          <fieldset disabled={isSubmitting} className="contents">
            {/* Mode inventarisasi: kembali ke tampilan cepat dari form lengkap */}
            {inventoryMode && isEditing && showFullForm && (
              <button
                type="button"
                onClick={() => setShowFullForm(false)}
                data-testid="back-to-quick-mode"
                className="w-full h-9 flex items-center justify-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />Kembali ke Mode Cepat
              </button>
            )}
            {formSection === "basic" && (<>
              <div className="space-y-1">
                <Label className="text-xs">Kode Aset *</Label>
                {(() => {
                  const kodeLocked = !!categories.find(c => c.kode_aset && c.label === formData.category);
                  return (
                    <div className="flex gap-1.5">
                      <Input name="asset_code" value={formData.asset_code} onChange={handleInputChange} placeholder="Cari di referensi atau ketik kode" required className={`h-8 bg-muted flex-1 min-w-0${fieldErrCls("asset_code")}`} readOnly={kodeLocked} aria-invalid={!!fieldErrors.asset_code} />
                      {isEditing && !kodeLocked && (
                        <Popover open={kodePickerOpen} onOpenChange={setKodePickerOpen}>
                          <PopoverTrigger asChild>
                            <button type="button" title="Cari kode barang di referensi kodefikasi" className="h-8 min-h-0 min-w-0 px-2.5 rounded-md border border-input bg-card hover:bg-muted flex items-center gap-1 text-xs shrink-0" data-testid="asset-code-picker">
                              <Search className="w-3.5 h-3.5" /><span className="hidden sm:inline">Referensi</span>
                            </button>
                          </PopoverTrigger>
                          <PopoverContent align="start" collisionPadding={12} className="z-[160] max-h-[var(--radix-popover-content-available-height)] w-[calc(100vw-24px)] max-w-sm overflow-y-auto p-0">
                            <div className="p-2">
                              <Input placeholder="Cari kode / nama barang…" value={kodeQuery} onChange={e => setKodeQuery(e.target.value)} className="h-8 mb-2" data-testid="asset-code-picker-search" />
                              <ScrollArea className="h-56">
                                {kodeResults === null ? (
                                  <div className="text-xs text-center text-muted-foreground py-3">Referensi tak tersedia (offline). Ketik kode manual.</div>
                                ) : kodeLoading ? (
                                  <div className="text-xs text-center text-muted-foreground py-3">Memuat…</div>
                                ) : kodeResults.length === 0 ? (
                                  <div className="text-xs text-center text-muted-foreground py-3">{kodeQuery.trim() ? "Tidak ditemukan" : "Ketik untuk mencari kode barang"}</div>
                                ) : kodeResults.map(it => (
                                  <button type="button" key={it.kode} onClick={() => onPickKode(it)} className="w-full text-left px-2 py-1.5 rounded hover:bg-accent flex items-start gap-2 min-w-0" data-testid={`asset-code-opt-${it.kode}`}>
                                    <span className="font-mono text-xs text-foreground shrink-0">{it.kode}</span>
                                    <span className="flex-1 min-w-0">
                                      <span className="block text-xs text-foreground/90 break-words">{it.uraian}</span>
                                      <span className="block text-[10px] text-muted-foreground">{it.level} {it.label_level}{it.meta?.satuan ? ` · ${it.meta.satuan}` : ""}{it.is_persediaan ? " · persediaan" : ""}</span>
                                    </span>
                                    {formData.asset_code === it.kode && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />}
                                  </button>
                                ))}
                              </ScrollArea>
                            </div>
                          </PopoverContent>
                        </Popover>
                      )}
                    </div>
                  );
                })()}
                {renderFieldError("asset_code")}
                {/* Peringatan kodefikasi LIVE (non-blocking, §5A Prinsip 2) —
                    tak menghalangi simpan; hanya mengingatkan agar referensi
                    kodefikasi dilengkapi. Sembunyi bila field error sudah ada. */}
                {kodefikasiWarn && !fieldErrors.asset_code && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 flex items-start gap-1" data-testid="kodefikasi-warning">
                    <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" />
                    <span>{kodefikasiWarn.pesan}</span>
                  </p>
                )}
                {/* Konfirmasi positif: kode terdaftar penuh → nama resmi referensi. */}
                {!kodefikasiWarn && !fieldErrors.asset_code && kodeRefNama && (
                  <p className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-start gap-1" data-testid="kodefikasi-ok">
                    <Check className="w-3 h-3 mt-0.5 flex-shrink-0" />
                    <span>Terhubung ke referensi: {kodeRefNama}</span>
                  </p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1 min-w-0"><Label className="text-xs">NUP</Label><Input name="NUP" value={formData.NUP} onChange={handleInputChange} placeholder="1" className="h-8" /></div>
                <div className="space-y-1 min-w-0"><Label className="text-xs" htmlFor={idF("serial_number")}>Serial Number</Label><Input id={idF("serial_number")} name="serial_number" value={formData.serial_number} onChange={handleInputChange} className="h-8" /></div>
              </div>
              <div className="space-y-1"><Label className="text-xs" htmlFor={idF("asset_name")}>Nama Aset *</Label><Input id={idF("asset_name")} name="asset_name" value={formData.asset_name} onChange={handleInputChange} required className={`h-8${fieldErrCls("asset_name")}`} aria-invalid={!!fieldErrors.asset_name} />{renderFieldError("asset_name")}</div>
              
              {/* Category */}
              <div className="space-y-1">
                <div className="flex justify-between items-center">
                  <Label className="text-xs">Kategori *</Label>
                  <Button type="button" variant="ghost" size="sm" onClick={onShowCategoryManager} aria-label="Kelola kategori" title="Kelola kategori" className="h-5 w-5 p-0"><Settings className="w-3 h-3" /></Button>
                </div>
                <Popover open={categoryDropdownOpen} onOpenChange={setCategoryDropdownOpen}>
                  <PopoverTrigger asChild>
                    <button type="button" data-testid="asset-category-picker" className="flex items-start px-3 py-2 text-sm bg-card hover:bg-accent w-full min-h-[32px] border rounded-md">
                      <div className="flex-1 overflow-x-auto min-w-0 pb-0.5">
                        <span className="whitespace-nowrap text-left block text-xs">
                          {formData.category ? `${categories.find(c => c.label === formData.category)?.kode_aset || ''} ${formData.category}`.trim() : 'Pilih kategori'}
                        </span>
                      </div>
                      <ChevronDown className="w-3.5 h-3.5 flex-shrink-0 ml-2 mt-0.5" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" collisionPadding={12} className="z-[160] max-h-[var(--radix-popover-content-available-height)] w-[calc(100vw-24px)] max-w-sm overflow-y-auto p-0">
                    <div className="p-2">
                      <Input placeholder="Cari kode/deskripsi..." value={categorySearch} onChange={e => setCategorySearch(e.target.value)} className="h-8 mb-2" />
                      <ScrollArea className="h-48">
                        {filteredCategories.map(c => (
                          <button type="button" key={c.id} onClick={() => {
                            handleSelectChange("category", c.label);
                            if (c.kode_aset) { setFormData(p => ({ ...p, asset_code: c.kode_aset })); clearFieldError("asset_code"); }
                            // Kategori "dummy": NUP dari URUTAN LOKAL BERSAMA
                            // (temuan audit G3). Dulu jalur ini memanggil
                            // next-nup mentah — melewati (dan tidak menaikkan)
                            // reserveDummyNup yang dipakai Kamera Penuh &
                            // tambah-cepat peta. Server hanya menghitung aset
                            // yang SUDAH tersimpan, jadi saat masih ada aset
                            // dummy di antrean, nomor yang dikembalikan sama
                            // dengan yang baru saja diterbitkan lokal → aset
                            // kembar. Satu sumber urutan untuk SEMUA jalur.
                            if (/dummy/i.test(c.label || "")) {
                              reserveDummyNup(c.kode_aset, c.label)
                                .then(nup => {
                                  if (nup) setFormData(p => p.NUP ? p : { ...p, NUP: nup });
                                })
                                .catch(() => {});
                            }
                            setCategoryDropdownOpen(false); setCategorySearch("");
                          }} className="flex w-full items-start rounded px-2 py-1.5 text-left hover:bg-accent">
                            <span className="break-words text-xs leading-snug flex-1">{c.kode_aset ? `${c.kode_aset} - ${c.label}` : c.label}</span>
                            {formData.category === c.label && <Check className="w-3.5 h-3.5 text-blue-600 ml-2 flex-shrink-0 mt-0.5" />}
                          </button>
                        ))}
                        {filteredCategories.length === 0 && <div className="text-xs text-center text-muted-foreground py-2">Tidak ditemukan</div>}
                      </ScrollArea>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
              
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1 min-w-0"><Label className="text-xs" htmlFor={idF("brand")}>Brand</Label><Input id={idF("brand")} name="brand" value={formData.brand} onChange={handleInputChange} className="h-8" /></div>
                <div className="space-y-1 min-w-0"><Label className="text-xs" htmlFor={idF("model")}>Model</Label><Input id={idF("model")} name="model" value={formData.model} onChange={handleInputChange} className="h-8" /></div>
              </div>
              <div className="space-y-1"><Label className="text-xs">Kode Register</Label><Input name="kode_register" value={formData.kode_register} onChange={handleInputChange} placeholder="32 karakter hex" maxLength={32} className="h-8" /></div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1 min-w-0"><Label className="text-xs">Tanggal Beli</Label><InputTanggal name="purchase_date" value={formData.purchase_date} onChange={handleInputChange} className="h-8 min-h-0 min-w-0 gap-1 px-2 py-0 text-sm [&_svg]:ml-0" aria-label="Tanggal beli" data-testid="asset-purchase-date" /></div>
                <div className="space-y-1"><Label className="text-xs" htmlFor={idF("purchase_price")}>Harga (Rp)</Label><Input id={idF("purchase_price")} type="number" name="purchase_price" value={formData.purchase_price} onChange={handleInputChange} className="h-8" /></div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-xs">Garansi hingga{garansiOtomatis ? <span className="ml-1 text-[10px] text-sky-600 dark:text-sky-400 font-normal">otomatis</span> : null}</Label>
                  <InputTanggal name="garansi_hingga" value={formData.garansi_hingga || ""} onChange={handleInputChange} className="h-8 min-h-0 min-w-0 gap-1 px-2 py-0 text-sm [&_svg]:ml-0" aria-label="Garansi hingga" data-testid="asset-garansi" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Jenis garansi</Label>
                  <Input name="garansi_jenis" value={formData.garansi_jenis || ""} onChange={handleInputChange} list="garansi-jenis-opsi" placeholder="mis. Pabrikan" className="h-8" data-testid="asset-garansi-jenis" />
                  <datalist id="garansi-jenis-opsi">
                    {["Pabrikan", "Distributor", "Toko", "Purna Jual", "Lainnya"].map((j) => <option key={j} value={j} />)}
                  </datalist>
                </div>
                <p className="text-[10px] text-muted-foreground col-span-2 -mt-1">Tanggal berakhir garansi (rentang lazim sejak tanggal perolehan) + jenis/tipenya. Kosongkan bila tidak ada.</p>
              </div>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" className="min-w-0 min-h-0"
                  checked={(formData.barang_bersejarah || "").toLowerCase() === "ya"}
                  onChange={(e) => handleInputChange({ target: { name: "barang_bersejarah", value: e.target.checked ? "Ya" : "" } })}
                  data-testid="asset-barang-bersejarah" />
                <span><b>{ASSET_FIELD_REGISTRY.barang_bersejarah.label}</b> — masuk seksi Laporan Barang Bersejarah pada LBP (PSAP 07: diungkapkan dalam kuantitas).</span>
              </label>
              <div className="space-y-1"><Label className="text-xs">Lokasi</Label><Input name="location" value={formData.location} onChange={handleInputChange} className="h-8" list="daftar-ruangan-master" placeholder="pilih ruangan / ketik bebas" /><datalist id="daftar-ruangan-master">{ruanganNames.map((n) => <option key={n} value={n} />)}</datalist></div>
              <div className="space-y-1">
                <Label htmlFor="asset-lokasi-denah" className="text-xs">Lokasi Denah (otomatis)</Label>
                <textarea id="asset-lokasi-denah" readOnly rows={2}
                  value={isFormLoading ? "Memuat penempatan denah…" : keteranganLokasiDenah(infoDenahAset, { dariCache: offlineNotice })}
                  className="w-full rounded-md border border-input bg-muted px-3 py-2 text-xs resize-none"
                  data-testid="asset-lokasi-denah" />
                <p className="text-[10px] text-muted-foreground">Hasil penempatan tersimpan. Setelah mengubah koordinat, gunakan Denah untuk deteksi ulang. Lokasi manual tidak ditimpa.</p>
              </div>
              {/* Unit organisasi — SATU pilihan yang mengisi Eselon I–V sekaligus.
                  Dua select terpisah dulu hanya sampai Eselon II, dan sumbernya
                  daftar teks yang diketik pada kegiatan; kini dari master unit,
                  dibatasi lingkup kegiatan ini. */}
              {unitPilihan.length > 0 ? (
                <div className="space-y-1">
                  <Label className="text-xs">Unit Organisasi</Label>
                  {/* Pemilih berdialog & bercari — lihat PemilihUnitOrganisasi
                      untuk sebab `<select>` bawaan ditinggalkan di sini. */}
                  <PemilihUnitOrganisasi
                    pilihan={unitPilihan} pohon={unitPohon}
                    nilai={unitDariField(formData, unitPohon)}
                    onPilih={(id) => setFormData((p) => ({ ...p, ...fieldEselon(id, unitPohon) }))} />
                  {/* Yang TERCATAT ditampilkan apa adanya, termasuk saat ia tak
                      cocok dengan unit mana pun di master — aset lama dan aset
                      hasil impor kerap begitu, dan menyembunyikannya membuat
                      form terlihat kosong padahal datanya ada. */}
                  {(formData.eselon1 || formData.eselon2 || formData.eselon3
                    || formData.eselon4 || formData.eselon5) && (
                    <p className="text-[10px] text-muted-foreground" data-testid="asset-unit-tercatat">
                      Tercatat: {[formData.eselon1, formData.eselon2, formData.eselon3,
                                  formData.eselon4, formData.eselon5].filter(Boolean).join(" / ")}
                      {!unitDariField(formData, unitPohon) && " — belum cocok dengan master unit"}
                    </p>
                  )}
                </div>
              ) : (() => {
                /* Jalur WARISAN: dipakai hanya saat master unit belum terisi.
                   Kedua tingkatnya — dan kolom yang ditulisinya — mengikuti
                   puncak satker, bukan dipatok Eselon I/II. Struktur ringkas
                   pada kegiatan menyimpan kedua laci itu di `eselon1`, tetapi
                   ARTI lacinya relatif; yang tercatat pada asetnya harus
                   menyebut tingkat yang sebenarnya. */
                const [lv1, lv2] = levelRingkas(akarUnit);
                const f1 = fieldLevel(lv1);
                const f2 = lv2 ? fieldLevel(lv2) : "";
                return (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1"><Label className="text-xs" htmlFor={idF("unit-1")}>{labelLevel(lv1)}</Label>
                    <select id={idF("unit-1")} name={f1} value={formData[f1] || ''} onChange={e => { handleInputChange(e); if (f2) setFormData(p => ({...p, [f2]: ''})); }} className="w-full h-8 px-2 rounded-md border border-input bg-background text-sm" data-testid="asset-eselon1-select">
                      <option value="">-- Pilih {labelLevel(lv1)} --</option>
                      {(activity?.eselon1 || []).map((es, i) => {
                        const nama = typeof es === 'object' ? es.nama : es;
                        return <option key={i} value={nama}>{nama}</option>;
                      })}
                    </select>
                  </div>
                  {f2 && (
                  <div className="space-y-1"><Label className="text-xs" htmlFor={idF("unit-2")}>{labelLevel(lv2)}</Label>
                    <select id={idF("unit-2")} name={f2} value={formData[f2] || ''} onChange={handleInputChange} className="w-full h-8 px-2 rounded-md border border-input bg-background text-sm" data-testid="asset-eselon2-select">
                      <option value="">-- Pilih {labelLevel(lv2)} --</option>
                      {(() => {
                        const sel = (activity?.eselon1 || []).find(es => (typeof es === 'object' ? es.nama : es) === formData[f1]);
                        return (sel && typeof sel === 'object' ? sel.eselon2 || [] : []).map((e2, i) => <option key={i} value={e2}>{e2}</option>);
                      })()}
                    </select>
                  </div>
                  )}
                </div>
                );
              })()}
              {/* Pengguna — melekat ke Individual/Jabatan/Operasional + BAST */}
              <div className="p-2 bg-muted rounded-lg space-y-2" data-testid="pengguna-section">
                <div className="flex items-center gap-1.5"><UserRound className="w-3.5 h-3.5 text-muted-foreground" /><Label className="text-xs font-medium">Pengguna</Label></div>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">Melekat ke</Label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PENGGUNA_MELEKAT_OPTIONS.map(o => (
                      <button
                        key={o} type="button"
                        aria-pressed={formData.pengguna_melekat_ke === o}
                        onClick={() => handlePenggunaMelekatChange(o)}
                        data-testid={`pengguna-melekat-${o}`}
                        className={`h-7 rounded-md border text-[10px] font-semibold leading-tight px-1 transition-colors ${
                          formData.pengguna_melekat_ke === o
                            ? "bg-teal-700 border-teal-700 text-white"
                            : "bg-card border-border text-foreground/80 hover:bg-accent"
                        }`}
                      >
                        {o}
                      </button>
                    ))}
                  </div>
                </div>
                {formData.pengguna_melekat_ke === "Jabatan" && (
                  <div className="space-y-1">
                    <Label className="text-xs">Nama Jabatan *</Label>
                    <Input name="pengguna_jabatan" value={formData.pengguna_jabatan} onChange={handleInputChange} placeholder="Contoh: Kepala Subbagian Umum" className={`h-8${fieldErrCls("pengguna_jabatan")}`} aria-invalid={!!fieldErrors.pengguna_jabatan} data-testid="input-pengguna-jabatan" />
                    {renderFieldError("pengguna_jabatan")}
                  </div>
                )}
                {formData.pengguna_melekat_ke === "Operasional" && (
                  <div className="space-y-1">
                    <Label className="text-xs">Jenis Operasional</Label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {OPERASIONAL_JENIS_OPTIONS.map(o => (
                        <button
                          key={o} type="button"
                          aria-pressed={formData.operasional_jenis === o}
                          onClick={() => handleOperasionalJenisChange(o)}
                          data-testid={`operasional-jenis-${o}`}
                          className={`h-7 rounded-md border text-[10px] font-semibold leading-tight px-1 transition-colors ${
                            formData.operasional_jenis === o
                              ? "bg-teal-700 border-teal-700 text-white"
                              : "bg-card border-border text-foreground/80 hover:bg-muted"
                          }`}
                        >
                          {o}
                        </button>
                      ))}
                    </div>
                    <p className="text-[9px] text-muted-foreground italic">Ruangan = barang harus tetap berada di ruang tersebut.</p>
                  </div>
                )}
                <div className="space-y-1">
                  <Label className="text-xs flex items-center gap-1.5" htmlFor={idF("user")}>
                    {PENGGUNA_NAME_LABELS[formData.pengguna_melekat_ke] || "Pengguna"}
                    <IkonKelompok nomor={nipTunda} />
                  </Label>
                  <div className="flex gap-1.5">
                    <Input id={idF("user")} name="user" value={formData.user} onChange={handleInputChange} className="h-8 flex-1 min-w-0" data-testid="input-pengguna-nama" />
                    {/* Tap kartu e-KTP → pegawai terisi otomatis (identifikasi cepat) */}
                    <button type="button" title="Tap kartu pegawai (e-KTP/NFC)"
                      onClick={() => setKartuTapOpen(true)}
                      className="h-8 px-2 rounded-md border border-input bg-card hover:bg-muted flex items-center shrink-0 min-w-0 min-h-0"
                      data-testid="pengguna-tap-kartu">
                      <IdCard className="w-3.5 h-3.5 text-blue-600" />
                    </button>
                    <Popover open={pegawaiPickerOpen} onOpenChange={setPegawaiPickerOpen}>
                      <PopoverTrigger asChild>
                        <button type="button" title="Pilih dari Master Pegawai" className="h-8 min-h-0 min-w-0 px-2.5 rounded-md border border-input bg-card hover:bg-muted flex items-center gap-1 text-xs shrink-0" data-testid="pengguna-pegawai-picker">
                          <Search className="w-3.5 h-3.5" /><span className="hidden sm:inline">Pegawai</span>
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="start" collisionPadding={12} className="z-[160] max-h-[var(--radix-popover-content-available-height)] w-[calc(100vw-24px)] max-w-sm overflow-y-auto p-0">
                        <div className="p-2">
                          <div className="mb-2">
                            <PilihKelompok kelompok={kelompokPemilih} tataran={tataranPemilih}
                              awalanTestId="pengguna-pegawai" onKelompok={setKelompokPemilih}
                              onTataran={setTataranPemilih} />
                          </div>
                          {kelompokPemilih !== "internal" ? (
                            <CariOrangLuar kelompok={kelompokPemilih} tataran={tataranPemilih}
                              onPilih={onPickPegawai} testId="pengguna-pegawai-luar"
                              terpilihNip={formData.pengguna_nip || ""} />
                          ) : (<>
                          <Input placeholder="Cari nama / NIP pegawai…" value={pegawaiQuery} onChange={e => setPegawaiQuery(e.target.value)} className="h-8 mb-2" data-testid="pengguna-pegawai-search" />
                          <ScrollArea className="h-56">
                            {pegawaiResults === null ? (
                              <div className="text-xs text-center text-muted-foreground py-3">Master Pegawai tak tersedia (offline). Ketik manual.</div>
                            ) : pegawaiResults === undefined ? (
                              <div className="text-xs text-center text-muted-foreground py-3">Memuat…</div>
                            ) : pegawaiResults.length === 0 ? (
                              <div className="text-xs text-center text-muted-foreground py-3">{pegawaiQuery.trim() ? "Tidak ditemukan" : "Belum ada pegawai di master"}</div>
                            ) : pegawaiResults.map(p => (
                              <button type="button" key={p.id || p.nip} onClick={() => onPickPegawai(p)} className="w-full text-left px-2 py-1.5 rounded hover:bg-accent flex items-start gap-2 min-w-0" data-testid={`pengguna-pegawai-opt-${p.nip || p.id}`}>
                                <span className="flex-1 min-w-0">
                                  <span className="block text-xs text-foreground/90 break-words">{p.nama}</span>
                                  <span className="block text-[10px] text-muted-foreground font-mono">{p.nip || "tanpa NIP"}{p.jabatan ? ` · ${p.jabatan}` : ""}{p.unit_kerja ? ` · ${p.unit_kerja}` : ""}</span>
                                </span>
                                {(formData.pengguna_nip && p.nip === formData.pengguna_nip) && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />}
                              </button>
                            ))}
                          </ScrollArea>
                          </>)}
                        </div>
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">NIP/NIK Pegawai</Label>
                  <Input name="pengguna_nip" value={formData.pengguna_nip} onChange={handleInputChange} placeholder="NIP/NIK pegawai pengguna" className="h-8" data-testid="input-pengguna-nip" />
                  {penggunaNipWarn && (
                    <p className="text-[10px] text-amber-600 dark:text-amber-400 flex items-start gap-1" data-testid="pengguna-nip-warning">
                      <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" />
                      <span>NIP/NIK belum terdaftar di Master Pegawai maupun direktori orang luar — daftarkan agar pencatatan konsisten.</span>
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Nomor BAST</Label>
                  <div className="flex gap-1.5">
                    <Input name="nomor_bast" value={formData.nomor_bast} onChange={handleInputChange} placeholder="Nomor BAST" className="h-8 flex-1 min-w-0" data-testid="input-nomor-bast" />
                    {isEditing && (
                      <Button
                        type="button" variant="outline" size="sm"
                        className="h-8 min-h-0 min-w-0 px-2 text-[10px] flex-shrink-0"
                        onClick={() => bastInputRef.current?.click()}
                        disabled={bastUploading || bastInfo?.terkelola}
                        title={bastInfo?.terkelola ? "Lampiran mengikuti BAST terapan; perubahan melalui revisi resmi di riwayat BAST" : "Unggah dokumen BAST (PDF/gambar, maks 10MB)"}
                        data-testid="bast-upload-btn"
                      >
                        {bastUploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                        <span className="ml-1">{bastUploading ? "Unggah..." : "Upload BAST"}</span>
                      </Button>
                    )}
                  </div>
                  {isEditing && (bastInfo?.file_id || bastInfo?.terkelola) && (
                    <button
                      type="button"
                      onClick={handleBastPreview}
                      data-testid="bast-preview-btn"
                      title={`${bastInfo.terkelola ? "BAST terapan" : "Lampiran BAST"}${bastInfo.filename ? `: ${bastInfo.filename}` : ""} — dokumen terkini diperiksa saat dibuka`}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 text-[10px] font-semibold hover:bg-emerald-500/25 max-w-full min-w-0 min-h-0"
                    >
                      <Eye className="w-3 h-3 flex-shrink-0" />
                      <span className="truncate">{bastInfo.terkelola ? "BAST terhubung — lihat dokumen terkini" : "Lampiran BAST tersedia — lihat foto/dokumen"}</span>
                    </button>
                  )}
                  {bastInfo?.usang && (
                    <p className="text-[9px] text-amber-600 dark:text-amber-400 font-medium leading-snug"
                      title="Kode/nama barang berubah (reklasifikasi/penyesuaian) setelah BAST terakhir dilampirkan">
                      ⚠ Kode/nama berubah setelah BAST terakhir — BAST merujuk data lama (dokumen historis tetap sah; terbitkan BAST baru bila diperlukan).
                    </p>
                  )}
                  {!isEditing && (
                    <p className="text-[9px] text-muted-foreground italic">Simpan aset terlebih dahulu untuk mengunggah file BAST.</p>
                  )}
                </div>
                <input ref={bastInputRef} type="file" accept=".pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={handleBastUpload} data-testid="bast-file-input" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1"><Label className="text-xs">Kondisi</Label>
                  <Select value={formData.condition} onValueChange={v => handleSelectChange("condition", v)}><SelectTrigger className="h-8" aria-label="Kondisi"><SelectValue /></SelectTrigger>
                    <SelectContent>{CONDITION_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.value}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-1"><Label className="text-xs">Status</Label>
                  <Select value={formData.status} onValueChange={v => handleSelectChange("status", v)}><SelectTrigger className="h-8" aria-label="Status"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Aktif">Aktif</SelectItem>
                      <SelectItem value="Idle">Idle</SelectItem>
                      <SelectItem value="Maintenance">Maintenance</SelectItem>
                      <SelectItem value="Nonaktif">Nonaktif</SelectItem>
                    </SelectContent></Select></div>
              </div>
              
              {/* Stiker */}
              <div className="p-2 bg-muted rounded-lg space-y-2">
                <div className="flex items-center gap-1.5"><Tag className="w-3.5 h-3.5 text-muted-foreground" /><Label className="text-xs font-medium">Informasi Stiker</Label></div>
                <div className="grid grid-cols-2 gap-2">
                  <Select value={formData.stiker_status} onValueChange={handleStikerStatusChange}><SelectTrigger className="h-7 text-xs" aria-label="Status stiker"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="Belum Terpasang">Belum Terpasang</SelectItem><SelectItem value="Sudah Terpasang">Sudah Terpasang</SelectItem></SelectContent></Select>
                  <Select value={formData.stiker_ukuran || ""} onValueChange={v => setFormData(p => ({...p, stiker_ukuran: v}))}>
                    <SelectTrigger className="h-7 text-xs" aria-label="Ukuran stiker"><SelectValue placeholder="Pilih ukuran" /></SelectTrigger>
                    <SelectContent>
                      {UKURAN_STIKER.map(u => (
                        <SelectItem key={u} value={u}>{u}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {/* Stiker Photo Selection */}
                {formData.stiker_status === "Sudah Terpasang" && currentPhotoCount > 0 && (
                  <div className="space-y-1 pt-1 border-t border-border">
                    <Label className="text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
                      Pilih Foto Stiker {formData.stiker_photo_index !== null && formData.stiker_photo_index !== undefined ? `(Foto ${formData.stiker_photo_index + 1})` : '(Belum dipilih)'}
                    </Label>
                    <div className="flex gap-1.5 flex-wrap">
                      {(isEditing ? photoItems : formData.photos).map((item, i) => {
                        const src = isEditing ? item.thumbnail : item;
                        return (
                          <div key={i}
                            data-testid={`stiker-photo-option-${i}`}
                            onClick={() => setFormData(prev => ({ ...prev, stiker_photo_index: prev.stiker_photo_index === indeksFinal(i) ? null : indeksFinal(i) }))}
                            className={`relative w-12 h-12 rounded cursor-pointer border-2 transition-all ${
                              indeksFinal(i) === formData.stiker_photo_index
                                ? 'border-emerald-500 ring-1 ring-emerald-300 shadow-sm'
                                : 'border-border hover:border-emerald-300 opacity-60 hover:opacity-100'
                            }`}
                          >
                            <img src={src} alt="" loading="lazy" className="w-full h-full object-cover rounded bg-muted" />
                            {indeksFinal(i) === formData.stiker_photo_index && (
                              <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-emerald-500 text-white text-[7px] px-1 rounded whitespace-nowrap">Stiker</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {formData.stiker_photo_index === null && (
                      <p className="text-[9px] text-amber-600 italic">Klik foto di atas untuk memilih sebagai foto stiker</p>
                    )}
                  </div>
                )}
                {formData.stiker_status === "Sudah Terpasang" && currentPhotoCount === 0 && (
                  <p className="text-[9px] text-amber-600 italic pt-1 border-t border-border">Upload foto terlebih dahulu untuk memilih foto stiker</p>
                )}
              </div>
              
              {/* Status Inventarisasi (SE 17/SE/M/2024) */}
              <div className="p-2 bg-amber-50 dark:bg-amber-900/20 rounded-lg space-y-2 border border-amber-200 dark:border-amber-700">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5"><ClipboardList className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" /><Label className="text-xs font-medium text-amber-800 dark:text-amber-300">Status Inventarisasi</Label></div>
                  <button
                    type="button"
                    onClick={() => setShowGuide(p => !p)}
                    className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-medium transition-all duration-200 border ${
                      showGuide 
                        ? 'bg-blue-500 text-white border-blue-500 shadow-sm shadow-blue-200' 
                        : 'bg-card text-muted-foreground border-border hover:border-teal-400 hover:text-blue-500'
                    }`}
                    title={showGuide ? "Sembunyikan panduan" : "Tampilkan panduan"}
                  >
                    <HelpCircle className="w-2.5 h-2.5" />
                    <span>{showGuide ? 'ON' : 'OFF'}</span>
                  </button>
                </div>
                <Select value={formData.inventory_status || "Belum Diinventarisasi"} onValueChange={handleInventoryStatusChange}>
                  <SelectTrigger className="h-7 text-xs" aria-label="Status inventarisasi"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Belum Diinventarisasi">Belum Diinventarisasi</SelectItem>
                    <SelectItem value="Ditemukan">Ditemukan</SelectItem>
                    <SelectItem value="Tidak Ditemukan">Tidak Ditemukan</SelectItem>
                    <SelectItem value="Berlebih">Berlebih</SelectItem>
                    <SelectItem value="Sengketa">Sengketa</SelectItem>
                  </SelectContent>
                </Select>

                {/* === BERLEBIH SECTION === */}
                {formData.inventory_status === "Berlebih" && (
                  <div className="space-y-2 pt-1 border-t border-purple-200 dark:border-purple-700">
                    {showGuide && <StatusInfoCard status="Berlebih" />}
                    <div className="space-y-1">
                      <Label className="text-[10px] text-purple-700 dark:text-purple-400">Keterangan Berlebih</Label>
                      <textarea name="keterangan_berlebih" value={formData.keterangan_berlebih || ""} onChange={handleInputChange}
                        className="w-full border border-purple-200 dark:border-purple-700 rounded-md p-1.5 text-xs min-h-[40px] resize-none focus:ring-purple-300 focus:border-purple-400 bg-card text-foreground" placeholder="Jelaskan mengapa BMN dikategorikan berlebih..." />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-purple-700 dark:text-purple-400">Asal Usul BMN Berlebih</Label>
                      <textarea name="asal_usul_berlebih" value={formData.asal_usul_berlebih || ""} onChange={handleInputChange}
                        className="w-full border border-purple-200 dark:border-purple-700 rounded-md p-1.5 text-xs min-h-[40px] resize-none focus:ring-purple-300 focus:border-purple-400 bg-card text-foreground" placeholder="Asal usul perolehan BMN (hibah, transfer satker lain, dll)..." />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-purple-700 dark:text-purple-400">Tindak Lanjut</Label>
                      <textarea name="tindak_lanjut" value={formData.tindak_lanjut || ""} onChange={handleInputChange}
                        className="w-full border border-purple-200 dark:border-purple-700 rounded-md p-1.5 text-xs min-h-[40px] resize-none focus:ring-purple-300 focus:border-purple-400 bg-card text-foreground" placeholder="Tindak lanjut: pendaftaran, serah terima, pemindahtanganan..." />
                    </div>
                  </div>
                )}

                {/* === SENGKETA SECTION === */}
                {formData.inventory_status === "Sengketa" && (
                  <div className="space-y-2 pt-1 border-t border-rose-200 dark:border-rose-700">
                    {showGuide && <StatusInfoCard status="Sengketa" />}
                    <div className="space-y-1">
                      <Label className="text-[10px] text-rose-700 dark:text-rose-400">Nomor Perkara</Label>
                      <Input name="nomor_perkara" value={formData.nomor_perkara || ""} onChange={handleInputChange}
                        placeholder="Nomor perkara pengadilan..." className="h-7 text-xs border-rose-200 dark:border-rose-700 focus:ring-rose-300 focus:border-rose-400" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-rose-700 dark:text-rose-400">Pihak Bersengketa</Label>
                      <Input name="pihak_bersengketa" value={formData.pihak_bersengketa || ""} onChange={handleInputChange}
                        placeholder="Nama pihak yang bersengketa..." className="h-7 text-xs border-rose-200 dark:border-rose-700 focus:ring-rose-300 focus:border-rose-400" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-rose-700 dark:text-rose-400">Keterangan Sengketa</Label>
                      <textarea name="keterangan_sengketa" value={formData.keterangan_sengketa || ""} onChange={handleInputChange}
                        className="w-full border border-rose-200 dark:border-rose-700 rounded-md p-1.5 text-xs min-h-[40px] resize-none focus:ring-rose-300 focus:border-rose-400 bg-card text-foreground" placeholder="Jelaskan detail sengketa BMN..." />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-rose-700 dark:text-rose-400">Tindak Lanjut</Label>
                      <textarea name="tindak_lanjut" value={formData.tindak_lanjut || ""} onChange={handleInputChange}
                        className="w-full border border-rose-200 dark:border-rose-700 rounded-md p-1.5 text-xs min-h-[40px] resize-none focus:ring-rose-300 focus:border-rose-400 bg-card text-foreground" placeholder="Koordinasi hukum, pemantauan perkara..." />
                    </div>
                  </div>
                )}

                {/* Temuan pencatatan lapangan — SENGAJA di luar blok "Tidak
                    Ditemukan": cacat pencatatan paling sering ditemukan pada
                    barang yang JUSTRU KETEMU (kode tak sesuai fisik, stiker
                    tertempel di barang lain). Inilah penanda yang kelak
                    menyuplai usul reklasifikasi. */}
                <div className="space-y-1 pt-1 border-t border-border">
                  <Label className="text-[10px] text-sky-700 dark:text-sky-400">
                    Temuan Pencatatan <span className="text-muted-foreground font-normal">(opsional — berlaku juga bila barang ditemukan)</span>
                  </Label>
                  <Select value={formData.temuan_pencatatan || "__none__"}
                    onValueChange={v => handleSelectChange("temuan_pencatatan", v === "__none__" ? "" : v)}>
                    <SelectTrigger className="h-7 text-xs" aria-label="Temuan pencatatan" data-testid="select-temuan-pencatatan">
                      <SelectValue placeholder="Tidak ada temuan" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Tidak ada temuan</SelectItem>
                      {TEMUAN_PENCATATAN_OPTIONS.map(o => (
                        <SelectItem key={o} value={o}>{o}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {formData.inventory_status === "Tidak Ditemukan" && (
                  <div className="space-y-2 pt-1 border-t border-amber-200 dark:border-amber-700">
                    <div className="space-y-1">
                      <Label className="text-[10px] text-amber-700 dark:text-amber-400">Klasifikasi</Label>
                      <Select value={formData.klasifikasi_tidak_ditemukan || ""} onValueChange={handleKlasifikasiChange}>
                        <SelectTrigger className="h-7 text-xs" aria-label="Klasifikasi tidak ditemukan"><SelectValue placeholder="Pilih klasifikasi" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Kesalahan Pencatatan">Kesalahan Pencatatan</SelectItem>
                          <SelectItem value="Tidak Ditemukan Lainnya">Tidak Ditemukan Lainnya</SelectItem>
                        </SelectContent>
                      </Select>
                      {/* Info card for main klasifikasi - shows when klasifikasi selected but sub not yet */}
                      {showGuide && formData.klasifikasi_tidak_ditemukan && !formData.sub_klasifikasi && (
                        <ClassificationInfoCard klasifikasi={formData.klasifikasi_tidak_ditemukan} />
                      )}
                    </div>
                    {formData.klasifikasi_tidak_ditemukan && (
                      <div className="space-y-1">
                        <Label className="text-[10px] text-amber-700 dark:text-amber-400">Sub Klasifikasi</Label>
                        <Select value={formData.sub_klasifikasi || ""} onValueChange={v => setFormData(p => ({...p, sub_klasifikasi: v}))}>
                          <SelectTrigger className="h-7 text-xs" aria-label="Sub-klasifikasi"><SelectValue placeholder="Pilih sub-kategori" /></SelectTrigger>
                          <SelectContent>
                            {/* Salinan ketiga daftar ini dulu ditulis tangan di sini
                                dan bisa menua sendiri tanpa ada yang menagih. Kini
                                memakai konstanta bersama — satu sumber kebenaran,
                                selaras dengan server lewat uji anti-drift. */}
                            {(SUB_KLASIFIKASI_OPTIONS[formData.klasifikasi_tidak_ditemukan] || []).map(o => (
                              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {/* Info card for sub-klasifikasi - shows detailed guidance */}
                        {showGuide && formData.sub_klasifikasi && (
                          <ClassificationInfoCard subKlasifikasi={formData.sub_klasifikasi} klasifikasi={formData.klasifikasi_tidak_ditemukan} />
                        )}
                      </div>
                    )}
                    <div className="space-y-1">
                      <Label className="text-[10px] text-amber-700 dark:text-amber-400">Uraian Tidak Ditemukan</Label>
                      <textarea name="uraian_tidak_ditemukan" value={formData.uraian_tidak_ditemukan || ""} onChange={handleInputChange}
                        className="w-full border rounded-md p-1.5 text-xs min-h-[40px] resize-none bg-card text-foreground border-border" placeholder="Jelaskan detail mengapa BMN tidak ditemukan..." />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-amber-700 dark:text-amber-400">Tindak Lanjut</Label>
                      <textarea name="tindak_lanjut" value={formData.tindak_lanjut || ""} onChange={handleInputChange}
                        className="w-full border rounded-md p-1.5 text-xs min-h-[40px] resize-none bg-card text-foreground border-border" placeholder="Tindak lanjut yang sudah/akan dilakukan..." />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-amber-700 dark:text-amber-400">Kronologis</Label>
                      <textarea name="kronologis" value={formData.kronologis || ""} onChange={handleInputChange}
                        className="w-full border rounded-md p-1.5 text-xs min-h-[40px] resize-none bg-card text-foreground border-border" placeholder="Uraian kronologis ketidakberadaan BMN..." />
                    </div>
                  </div>
                )}

                {/* Koordinat Lokasi */}
                <div className="space-y-1 pt-1">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1">
                      <MapPin className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                      <Label className="text-[10px] text-amber-700 dark:text-amber-400">
                        Koordinat Lokasi
                        {(currentPhotoCount > 0 || (formData.inventory_status && formData.inventory_status !== "Belum Diinventarisasi")) && (
                          <span className="text-red-500 ml-0.5">*</span>
                        )}
                      </Label>
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={fetchGPS} disabled={gpsLoading}
                      className={`h-5 px-1.5 text-[10px] font-medium disabled:opacity-100 ${gpsLoading
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"}`}
                      data-testid="refresh-gps-btn">
                      {gpsLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <LocateFixed className="w-3 h-3" />}
                      <span className="ml-0.5">{gpsLoading ? 'Mencari...' : 'Ambil GPS'}</span>
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-0.5">
                      <Label className="text-[10px] text-muted-foreground">Latitude</Label>
                      <Input name="koordinat_latitude" value={formData.koordinat_latitude || ""} onChange={handleInputChange}
                        placeholder="-6.175110" className={`h-7 text-xs${fieldErrCls("koordinat_latitude")}`} aria-invalid={!!fieldErrors.koordinat_latitude} />
                    </div>
                    <div className="space-y-0.5">
                      <Label className="text-[10px] text-muted-foreground">Longitude</Label>
                      <Input name="koordinat_longitude" value={formData.koordinat_longitude || ""} onChange={handleInputChange}
                        placeholder="106.865036" className={`h-7 text-xs${fieldErrCls("koordinat_longitude")}`} aria-invalid={!!fieldErrors.koordinat_longitude} />
                    </div>
                  </div>
                  {(fieldErrors.koordinat_latitude || fieldErrors.koordinat_longitude) && renderFieldError(fieldErrors.koordinat_latitude ? "koordinat_latitude" : "koordinat_longitude")}
                </div>
              </div>
              
              {rambuAset && <MarkerRambuEditor key={sesiAset} fotoAset={photoSources} value={formData.marker_pin}
                latitude={formData.koordinat_latitude} longitude={formData.koordinat_longitude}
                bersama={bersama} onChange={ubahMarkerRambu}
                onSusunan={susunanPasangan => setFormData(p => ({ ...p, susunanPasangan }))}
                onBusyChange={setRambuBusy} scopeKey={editAsset?.id || formData.asset_code}
                disabled={isSubmitting || isFormLoading || pinBusy} color={STATUS_COLORS[formData.inventory_status]} />}
              {formData.susunanPasangan && !isDrafPasanganValid(pasangan, formData.susunanPasangan) &&
                <button type="button" className="text-xs text-destructive" onClick={() => setFormData(p => ({ ...p, susunanPasangan: null }))}>
                  Batalkan perubahan susunan pasangan sebelumnya
                </button>}
              <details className="rounded-lg border border-border p-2">
                <summary className="cursor-pointer text-xs font-semibold min-h-[44px] flex items-center gap-1.5"><MarkerDesignIcon className="w-4 h-4 shrink-0" />Desain marker pin</summary>
                <MarkerPinEditor value={nilaiDesainPinAset(formData.marker_pin)} onChange={nilai => {
                  const marker_pin = rambuAset
                    ? enkodeRambu({ ...konfigurasiRambu(formData.marker_pin), pin: bacaMarkerPin(nilai) })
                    : nilai;
                  if (marker_pin.length > MAKS_JSON_RAMBU) {
                    toast.error("Desain marker terlalu besar. Kurangi gambar pada desain rambu.");
                    return;
                  }
                  setFormData(p => ({ ...p, marker_pin }));
                }} onBusyChange={setPinBusy} disabled={isSubmitting || isFormLoading || rambuBusy}
                  scopeKey={editAsset?.id || "baru"} color={STATUS_COLORS[formData.inventory_status]} />
              </details>

              {/* Photos */}
              <div className="space-y-1.5">
                <Label className="text-xs">Foto Aset ({currentPhotoCount}/6)</Label>
                <div className="flex gap-1.5 flex-wrap">
                  {isEditing ? (
                    /* Edit mode: render from photoItems (thumbnails) */
                    photoItems.map((item, i) => (
                      <div key={i} className="relative group">
                        <img src={item.thumbnail} alt="" loading="lazy" className={`w-14 h-14 object-cover rounded cursor-pointer border-2 bg-muted ${indeksFinal(i) === formData.thumbnail_index ? 'border-blue-500' : indeksFinal(i) === formData.stiker_photo_index ? 'border-emerald-500' : 'border-border'}`} onClick={() => setFormData(prev => ({ ...prev, thumbnail_index: indeksFinal(i) }))} data-testid={`photo-thumb-${i}`} />
                        <button type="button" onClick={() => requestPhotoDelete(i)} className="absolute -top-1.5 -right-1.5 bg-red-500 text-white rounded-full w-5 h-5 min-w-0 min-h-0 flex items-center justify-center opacity-0 group-hover:opacity-100" title="Hapus foto" aria-label="Hapus foto"><X className="w-3 h-3" /></button>
                        {item.type === 'new' && <div className="absolute -top-1 -left-1 bg-amber-500 text-white text-[8px] px-1 rounded" title="Foto baru — belum disimpan" data-testid={`photo-new-${i}`}>Baru</div>}
                        {indeksFinal(i) === formData.thumbnail_index && <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-blue-500 text-white text-[8px] px-1 rounded">Cover</div>}
                        {indeksFinal(i) === formData.stiker_photo_index && indeksFinal(i) !== formData.thumbnail_index && <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-emerald-500 text-white text-[8px] px-1 rounded">Stiker</div>}
                      </div>
                    ))
                  ) : (
                    /* Create mode: render from formData.photos */
                    formData.photos.map((p, i) => (
                      <div key={i} className="relative group">
                        <img src={p} alt="" className={`w-14 h-14 object-cover rounded cursor-pointer border-2 ${i === formData.thumbnail_index ? 'border-blue-500' : i === formData.stiker_photo_index ? 'border-emerald-500' : 'border-border'}`} onClick={() => setFormData(prev => ({ ...prev, thumbnail_index: i }))} />
                        <button type="button" onClick={() => requestPhotoDelete(i)} className="absolute -top-1.5 -right-1.5 bg-red-500 text-white rounded-full w-5 h-5 min-w-0 min-h-0 flex items-center justify-center opacity-0 group-hover:opacity-100" title="Hapus foto" aria-label="Hapus foto"><X className="w-3 h-3" /></button>
                        {i === formData.thumbnail_index && <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-blue-500 text-white text-[8px] px-1 rounded">Cover</div>}
                        {i === formData.stiker_photo_index && i !== formData.thumbnail_index && <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-emerald-500 text-white text-[8px] px-1 rounded">Stiker</div>}
                      </div>
                    ))
                  )}
                  <PhotoInputTiles full={currentPhotoCount >= 6} disabled={isSubmitting || isFormLoading}
                    onGallery={openGallery} onCamera={openCamera} onTimemark={openFullCamera}
                    onScan={isEditing && inventoryMode ? openFullCameraScan : undefined} />
                  <input ref={fileInputRef} type="file" accept="image/*" multiple onChange={handleImageChange} className="hidden" />
                  <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" onChange={handleImageChange} className="hidden" />
                </div>
              </div>
              <div className="space-y-1"><Label className="text-xs" htmlFor={idF("notes")}>Catatan</Label><Input id={idF("notes")} name="notes" value={formData.notes} onChange={handleInputChange} className="h-8" /></div>
            </>)}
            
            {formSection === "procurement" && (<>
              {/* No. PSP — BACA SAJA, dan memang tidak boleh diketik di sini.
                  Nomornya bukan milik form aset: ia datang dari register SK PSP
                  (dicatat di halaman Aset per Pemegang) atau dari referensi
                  hasil impor SIMAN V2. Kolom yang bisa diketik akan membuat
                  dua sumber kebenaran untuk satu fakta yang sama. Angkanya
                  sudah ter-scope per satker oleh server (lengkapi_psp). */}
              <div className="space-y-1">
                <Label className="text-xs">No. PSP</Label>
                <Input
                  value={infoPspAset?.no_psp || ""}
                  readOnly
                  placeholder="Belum ada penetapan status penggunaan"
                  className="h-8 bg-muted/60 text-muted-foreground cursor-default"
                  data-testid="asset-no-psp"
                />
                <p className="text-[10px] text-muted-foreground leading-snug">
                  {infoPspAset
                    ? keteranganPsp({ psp: infoPspAset })
                    : "Terisi otomatis setelah PSP tercatat di Penggunaan › Aset per Pemegang, atau terbaca dari impor SIMAN V2."}
                </p>
              </div>
              <div className="space-y-1"><Label className="text-xs">Nomor SPM</Label><Input name="nomor_spm" value={formData.nomor_spm} onChange={handleInputChange} placeholder="02847T/621001/2024" className="h-8" /></div>
              <div className="space-y-1"><Label className="text-xs">Perolehan Dari</Label><Input name="perolehan_dari_nama" value={formData.perolehan_dari_nama} onChange={handleInputChange} className="h-8" /></div>
              <PengadaanKontrakFields formData={formData} onChange={handleInputChange} />
              <div className="space-y-1"><Label htmlFor="asset-bukti-perolehan" className="text-xs">Bukti Perolehan (BAST/Kuitansi)</Label><Input id="asset-bukti-perolehan" name="nomor_bukti_perolehan" value={formData.nomor_bukti_perolehan} onChange={handleInputChange} className="h-8" data-testid="asset-bukti-perolehan" /></div>
              <div className="space-y-1"><Label className="text-xs">Supplier</Label><Input name="supplier" value={formData.supplier} onChange={handleInputChange} className="h-8" /></div>
            </>)}
            
            {formSection === "documents" && (
              isEditing && !checklistFullLoaded ? (
                <div className="py-8 flex flex-col items-center justify-center gap-2 text-muted-foreground" data-testid="checklist-loading">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
                  <span className="text-xs">Memuat dokumen & foto kelengkapan...</span>
                </div>
              ) : (
                <DocumentChecklist
                  checklist={formData.document_checklist}
                  onChange={handleChecklistChange}
                  assetId={editId}
                  assetVersion={assetVersion}
                />
              )
            )}
            
            {/* Submit Area */}
            <div className="pt-3 border-t sticky bottom-0 bg-card -mx-3 px-3 py-2">
              <div className="flex gap-2">
                <Button
                  id="asset-form-submit-btn" type="submit"
                  className={`flex-1 h-9 relative ${isEditing ? "bg-amber-600 hover:bg-amber-700" : ""}`}
                  disabled={isSubmitting || markerBusy}
                  onClick={() => {
                    if (isEditing && onSaveAndNavigate && assetIndex >= 0
                        && (assetIndex < totalAssetsInView - 1 || hasMoreToLoad)) {
                      navigationIntentRef.current = 'next';
                    }
                  }}
                  data-testid="asset-form-submit"
                >
                  {isSubmitting ? (
                    <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Menyimpan...</>
                  ) : (
                    <><Save className="w-4 h-4 mr-1" />{isEditing ? "Update" : "Simpan"}</>
                  )}
                  {saveQueueLength > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 bg-blue-500 text-white text-[9px] font-bold rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1 shadow-sm animate-pulse" data-testid="save-queue-badge">
                      {saveQueueLength}
                    </span>
                  )}
                </Button>
                {isEditing && <Button type="button" variant="outline" onClick={() => mintaKeluar(() => { resetForm(); onClose?.(); })} className="border-amber-300 text-amber-700" disabled={isSubmitting}><X className="w-4 h-4" />Tutup</Button>}
              </div>
            </div>
          </fieldset>
          </form>
        </div>}
      </aside>
      {/* Tap kartu e-KTP → pegawai dikenali → isi pengguna barang */}
      <KartuTapDialog open={kartuTapOpen} onOpenChange={setKartuTapOpen}
        onPegawai={onPickPegawai} />
    </>
  );
});

AssetForm.displayName = "AssetForm";
export default AssetForm;
