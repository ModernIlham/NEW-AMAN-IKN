"""Model baca dasbor. Satu dokumen aset yang lolos lingkup = satu unit."""

from dataclasses import dataclass

from asset_sorting import ekspresi_harga, harga_json, harga_teks_eksak


@dataclass(frozen=True)
class Dimensi:
    field: str
    batas: int
    dengan_nilai: bool = False
    urutan: str = "count"
    kosong: str = "Tidak Diketahui"


# Nama API, kolom sumber, dan aturan pemeringkatan dipakai juga saat serialisasi.
DIMENSI = {
    "by_category": Dimensi("category", 15, dengan_nilai=True, kosong="Lainnya"),
    "by_condition": Dimensi("condition", 20),
    "by_status": Dimensi("status", 20),
    "by_location": Dimensi("location", 10),
    "by_eselon": Dimensi("eselon1", 10, dengan_nilai=True, urutan="value"),
}


def _label(dimensi):
    # Normalisasi sebelum GROUP agar null, spasi dan string kosong tidak
    # menghasilkan beberapa irisan grafik bernama sama.
    teks = {"$convert": {"input": f"${dimensi.field}", "to": "string",
                         "onError": "", "onNull": ""}}
    return {"$let": {"vars": {"nama": {"$trim": {"input": teks}}},
                     "in": {"$cond": [{"$eq": ["$$nama", ""]}, dimensi.kosong, "$$nama"]}}}


def pipeline_grafik(query):
    # Harga Decimal128 dihitung sekali per aset, sebelum cabang kategori dan
    # eselon. Hanya enam kolom ringan yang diteruskan ke $facet.
    proyeksi = {"_id": 0, "harga": ekspresi_harga()}
    cabang = {"total": [{"$count": "jumlah"}]}
    for nama, dimensi in DIMENSI.items():
        proyeksi[dimensi.field] = _label(dimensi)
        grup = {"_id": f"${dimensi.field}", "count": {"$sum": 1}}
        if dimensi.dengan_nilai:
            grup["value"] = {"$sum": "$harga"}
        cabang[nama] = [
            {"$group": grup},
            {"$sort": {dimensi.urutan: -1, "_id": 1}},
            {"$limit": dimensi.batas},
        ]
    return [{"$match": query}, {"$project": proyeksi}, {"$facet": cabang}]


def hasil_grafik(facets):
    total = facets.get("total", [])
    hasil = {"total_assets": total[0]["jumlah"] if total else 0}
    for nama, dimensi in DIMENSI.items():
        baris = []
        for grup in facets.get(nama, []):
            item = {"name": grup["_id"], "count": grup["count"]}
            if dimensi.dengan_nilai:
                item["value"] = harga_json(grup["value"])
                item["value_exact"] = harga_teks_eksak(grup["value"])
            baris.append(item)
        hasil[nama] = baris
    return hasil
