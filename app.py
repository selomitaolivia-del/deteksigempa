
import math
import os

import numpy as np
import pandas as pd
from flask import Flask, Response, jsonify, render_template, request, send_from_directory


# ============================================================
# 1. KONFIGURASI
# ============================================================

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

DATA_PATH = os.environ.get(
    "EQ_DATA",
    os.path.join(BASE_DIR, "data", "earthquake_clustered.csv")
)

app = Flask(
    __name__,
    template_folder="templates",
    static_folder="assets",
    static_url_path="/static"
)

app.json.sort_keys = False

COLOR_NOISE = "#64748b"

PALETTE = [
    "#ff6b35",
    "#7c5cff",
    "#00d4ff",
    "#2dd4bf",
    "#f472b6",
    "#facc15",
    "#a3e635",
    "#60a5fa",
    "#fb7185",
    "#c084fc",
    "#34d399",
    "#fb923c",
]

LABEL_MAG = [
    "Mikro", "Minor", "Ringan", "Sedang",
    "Kuat", "Besar", "Dahsyat"
]

BATAS_MAG = [
    -math.inf, 2, 4, 5, 6, 7, 8, math.inf
]

LABEL_DEPTH = [
    "Dangkal (<70 km)",
    "Menengah (70-300 km)",
    "Dalam (>300 km)"
]

BATAS_DEPTH = [
    -math.inf, 70, 300, math.inf
]


# ============================================================
# 2. MEMUAT DATASET
# ============================================================

def load_data(path):
    if not os.path.exists(path):
        raise FileNotFoundError(
            f"Dataset tidak ditemukan: {path}\n"
            "Pastikan file earthquake_clustered.csv berada "
            "di dalam folder data."
        )

    df = pd.read_csv(path)

    wajib = [
        "mag",
        "depth",
        "latitude",
        "longitude",
        "cluster"
    ]

    hilang = [kolom for kolom in wajib if kolom not in df.columns]

    if hilang:
        raise ValueError(
            "Kolom wajib tidak ditemukan: " + ", ".join(hilang)
        )

    df = df.dropna(subset=wajib).copy()

    for kolom in wajib:
        df[kolom] = pd.to_numeric(df[kolom], errors="coerce")

    df = df.dropna(subset=wajib).copy()

    df["cluster"] = df["cluster"].astype(int)

    if "place" not in df.columns:
        df["place"] = "-"

    df["place"] = df["place"].fillna("-").astype(str)

    if "time" in df.columns:
        df["time"] = pd.to_datetime(
            df["time"],
            errors="coerce",
            utc=True
        )

    df["cluster_label"] = np.where(
        df["cluster"] == -1,
        "Noise",
        "Cluster " + df["cluster"].astype(str)
    )

    df["kategori_kedalaman"] = pd.cut(
        df["depth"],
        bins=BATAS_DEPTH,
        labels=LABEL_DEPTH,
        right=False
    ).astype(str)

    df["kategori_magnitudo"] = pd.cut(
        df["mag"],
        bins=BATAS_MAG,
        labels=LABEL_MAG,
        right=False
    ).astype(str)

    return df.reset_index(drop=True)


DF = load_data(DATA_PATH)
print("\n===== CEK DATA GEMPA =====")
print("Path:", DATA_PATH)
print("Jumlah data:", len(DF))
print("Kolom:", DF.columns.tolist())
print(DF.head(5).to_string())
print("==========================\n")

HAS_TIME = (
    "time" in DF.columns
    and DF["time"].notna().any()
)

DATE_MIN = (
    DF["time"].min().normalize()
    if HAS_TIME else None
)

DATE_MAX = (
    DF["time"].max().normalize()
    if HAS_TIME else None
)


# ============================================================
# 3. FUNGSI BANTU
# ============================================================

def urutkan_label(labels):
    angka = sorted(
        int(label.split()[1])
        for label in labels
        if label != "Noise"
    )

    hasil = [f"Cluster {a}" for a in angka]

    if "Noise" in labels:
        hasil.append("Noise")

    return hasil


def buat_color_map(labels):
    cmap = {}
    i = 0

    for label in labels:
        if label == "Noise":
            cmap[label] = COLOR_NOISE
        else:
            cmap[label] = PALETTE[i % len(PALETTE)]
            i += 1

    return cmap


CLUSTER_LABELS = urutkan_label(
    DF["cluster_label"].unique()
)

COLOR_MAP = buat_color_map(CLUSTER_LABELS)


TABLE_COLS = [
    "place",
    "mag",
    "depth",
    "latitude",
    "longitude",
    "cluster",
    "cluster_label",
    "kategori_magnitudo",
    "kategori_kedalaman",
]

if HAS_TIME:
    TABLE_COLS.append("time")


def kategori_mag(m):
    for batas, nama in zip(
        (2, 4, 5, 6, 7, 8),
        LABEL_MAG
    ):
        if m < batas:
            return nama

    return LABEL_MAG[-1]


def fmt_int(n):
    return f"{int(n):,}".replace(",", ".")


def fmt_dec(x, d=2):
    return f"{x:.{d}f}".replace(".", ",")


def get_float(args, key, default):
    try:
        nilai = float(args.get(key))
        return nilai if math.isfinite(nilai) else default
    except (TypeError, ValueError):
        return default


def parse_date(value):
    try:
        if not value:
            return None

        return pd.Timestamp(value, tz="UTC")

    except (ValueError, TypeError):
        return None


def sanitize(obj):
    if isinstance(obj, dict):
        return {
            k: sanitize(v)
            for k, v in obj.items()
        }

    if isinstance(obj, (list, tuple)):
        return [sanitize(v) for v in obj]

    if isinstance(obj, np.integer):
        return int(obj)

    if isinstance(obj, (np.floating, float)):
        if not math.isfinite(float(obj)):
            return None
        return float(obj)

    if isinstance(obj, np.bool_):
        return bool(obj)

    if pd.isna(obj):
        return None

    if isinstance(obj, pd.Timestamp):
        return obj.isoformat()

    return obj


# ============================================================
# 4. FILTER DATA
# ============================================================

def apply_filters(args):

    d = DF

    mag_min = get_float(
        args, "mag_min", -math.inf
    )

    mag_max = get_float(
        args, "mag_max", math.inf
    )

    dep_min = get_float(
        args, "depth_min", -math.inf
    )

    dep_max = get_float(
        args, "depth_max", math.inf
    )

    mask = (
        d["mag"].between(mag_min, mag_max)
        & d["depth"].between(dep_min, dep_max)
    )

    if "clusters" in args:
        pilihan = [
            c for c in args.get("clusters", "").split(",")
            if c
        ]

        mask &= d["cluster_label"].isin(pilihan)

    if HAS_TIME:

        awal = parse_date(args.get("date_start"))
        akhir = parse_date(args.get("date_end"))

        if awal is not None:
            mask &= d["time"] >= awal

        if akhir is not None:
            mask &= d["time"] < (
                akhir + pd.Timedelta(days=1)
            )

    return d[mask].copy()


# ============================================================
# 5. LOGIKA ANALISIS
# ============================================================

def build_analysis(d):

    total = len(d)

    if total == 0:
        return {
            "empty": True,
            "total": 0
        }

    rata = float(d["mag"].mean())
    mag_maks = float(d["mag"].max())

    n_cluster = int(
        d.loc[d["cluster"] != -1, "cluster"].nunique()
    )

    n_noise = int(
        (d["cluster"] == -1).sum()
    )

    p_noise = n_noise / total * 100
    p_cluster = 100 - p_noise

    dominan = d["kategori_kedalaman"].value_counts().idxmax()

    p_dominan = (
        d["kategori_kedalaman"] == dominan
    ).mean() * 100

    stats = {
        "total": total,
        "rata_mag": rata,
        "kategori_rata": kategori_mag(rata),
        "mag_maks": mag_maks,
        "kategori_maks": kategori_mag(mag_maks),
        "jumlah_cluster": n_cluster,
        "jumlah_noise": n_noise,
        "persen_noise": p_noise
    }

    # Ringkasan pola cluster

    if n_cluster == 0:

        kalimat_pola = (
            "Tidak ada kelompok yang terbentuk pada data ini, "
            "semua gempa tergolong noise."
        )

    else:

        if p_noise >= 50:
            tafsir = (
                "Lebih dari separuh gempa tersebar tidak beraturan, "
                "sehingga pola kelompoknya lemah."
            )

        elif p_noise <= 20:
            tafsir = (
                "Sebagian besar gempa membentuk pola kelompok yang jelas."
            )

        else:
            tafsir = (
                "Sebagian gempa membentuk kelompok, "
                "sebagian lainnya tersebar sendiri."
            )

        kalimat_pola = (
            f"Sebanyak **{fmt_dec(p_cluster, 1)}%** gempa membentuk "
            f"**{n_cluster} kelompok** berdasarkan kedekatan lokasi, "
            f"sedangkan **{fmt_dec(p_noise, 1)}%** tersebar sendiri "
            f"(noise). {tafsir}"
        )

    ringkasan = [
        f"Terdapat **{fmt_int(total)} kejadian gempa** "
        f"dengan magnitudo rata-rata **{fmt_dec(rata)}**, "
        f"tergolong kategori **{kategori_mag(rata).lower()}**.",

        kalimat_pola,

        f"Sebagian besar gempa (**{p_dominan:.0f}%**) "
        f"berada pada kedalaman **{dominan.lower()}**."
    ]

    if HAS_TIME and d["time"].notna().any():

        ringkasan.append(
            f"Data mencakup periode "
            f"**{d['time'].min().strftime('%d-%m-%Y')}** "
            f"sampai "
            f"**{d['time'].max().strftime('%d-%m-%Y')}**."
        )

    # Insight cluster terbesar

    data_cluster = d[d["cluster"] != -1]

    if not data_cluster.empty:

        top = data_cluster["cluster_label"].value_counts()

        kartu1 = {
            "judul": "Kelompok Terbesar",
            "isi": top.index[0],
            "sub": (
                f"{fmt_int(top.iloc[0])} gempa, atau "
                f"{fmt_dec(top.iloc[0] / total * 100, 1)}% "
                "dari seluruh data"
            )
        }

    else:

        kartu1 = {
            "judul": "Kelompok Terbesar",
            "isi": "-",
            "sub": "Tidak ada cluster pada data terfilter"
        }

    # Gempa terkuat

    kuat = d.loc[d["mag"].idxmax()]

    kartu2 = {
        "judul": "Gempa Terkuat",
        "isi": f"M {fmt_dec(kuat['mag'], 1)}",
        "sub": (
            f"Kategori {kategori_mag(kuat['mag']).lower()}, "
            f"lokasi: {kuat['place']}"
        )
    }

    kartu3 = {
        "judul": "Kedalaman Terbanyak",
        "isi": dominan,
        "sub": f"{p_dominan:.0f}% gempa berada pada kedalaman ini"
    }

    # Data titik peta

    points = {
        "lat": d["latitude"].round(3).tolist(),
        "lon": d["longitude"].round(3).tolist(),
        "mag": d["mag"].round(2).tolist(),
        "depth": d["depth"].round(1).tolist(),
        "place": d["place"].tolist(),
        "cluster": d["cluster_label"].tolist()
    }

    # Ringkasan tiap cluster

    ring = (
        d.groupby("cluster_label")
        .agg(
            jumlah=("mag", "size"),
            rata_mag=("mag", "mean"),
            mag_maks=("mag", "max"),
            rata_depth=("depth", "mean"),
            lat_pusat=("latitude", "mean"),
            lon_pusat=("longitude", "mean"),
            wilayah=(
                "place",
                lambda s: (
                    s.mode().iat[0]
                    if not s.mode().empty else "-"
                )
            )
        )
        .reset_index()
        .sort_values("jumlah", ascending=False)
    )

    ring.loc[
        ring["cluster_label"] == "Noise",
        ["lat_pusat", "lon_pusat"]
    ] = np.nan

    cluster_summary = ring.to_dict("records")

    # Kategori magnitudo

    kat_mag = (
        d["kategori_magnitudo"]
        .value_counts()
        .reindex(LABEL_MAG, fill_value=0)
    )

    # Kategori kedalaman

    kat_depth = (
        d["kategori_kedalaman"]
        .value_counts()
        .reindex(LABEL_DEPTH, fill_value=0)
    )

    # Tren gempa harian

    trend = None

    if HAS_TIME:

        t = d.dropna(subset=["time"])

        if not t.empty:

            harian = (
                t.set_index("time")
                .resample("D")
                .size()
            )

            trend = {
                "x": harian.index.strftime(
                    "%Y-%m-%d"
                ).tolist(),

                "y": harian.tolist()
            }

    # Statistik deskriptif

    desc = d[["mag", "depth"]].describe().round(2)

    describe = {
        col: desc[col].to_dict()
        for col in desc.columns
    }

    return sanitize({
        "empty": False,
        "total": total,
        "stats": stats,
        "ringkasan": ringkasan,
        "insights": [
            kartu1,
            kartu2,
            kartu3
        ],
        "points": points,
        "cluster_summary": cluster_summary,
        "kat_mag": {
            "labels": LABEL_MAG,
            "values": kat_mag.tolist()
        },
        "kat_depth": {
            "labels": LABEL_DEPTH,
            "values": kat_depth.tolist()
        },
        "trend": trend,
        "describe": describe
    })


# ============================================================
# 6. ROUTE HALAMAN UTAMA
# ============================================================

@app.get("/main.js")
def main_js():
    return send_from_directory(
        BASE_DIR,
        "main.js",
        mimetype="application/javascript"
    )


@app.get("/")
def index():
    return render_template("index.html")


# ============================================================
# 7. API METADATA
# ============================================================

@app.get("/api/meta")
def api_meta():

    return jsonify(sanitize({

        "total": len(DF),

        "cluster_labels": CLUSTER_LABELS,

        "color_map": COLOR_MAP,

        "bounds": {

            "mag": [
                math.floor(DF["mag"].min() * 10) / 10,
                math.ceil(DF["mag"].max() * 10) / 10
            ],

            "depth": [
                math.floor(DF["depth"].min()),
                math.ceil(DF["depth"].max())
            ]
        },

        "has_time": HAS_TIME,

        "date_range": (
            [
                DATE_MIN.strftime("%Y-%m-%d"),
                DATE_MAX.strftime("%Y-%m-%d")
            ]
            if HAS_TIME else None
        )
    }))


# ============================================================
# 8. API ANALISIS
# ============================================================

@app.get("/api/analysis")
def api_analysis():

    d = apply_filters(request.args)

    return jsonify(
        build_analysis(d)
    )


# ============================================================
# 9. API TABEL DATA
# ============================================================

@app.get("/api/table")
def api_table():

    d = apply_filters(request.args)

    q = request.args.get("q", "").strip()

    if q:
        d = d[
            d["place"].str.contains(
                q,
                case=False,
                regex=False,
                na=False
            )
        ]

    sort = request.args.get("sort")

    if sort in TABLE_COLS:

        d = d.sort_values(
            sort,
            ascending=request.args.get("order") != "desc",
            kind="stable"
        )

    per_page = int(
        min(
            max(get_float(request.args, "per_page", 15), 5),
            100
        )
    )

    total = len(d)

    pages = max(
        1,
        math.ceil(total / per_page)
    )

    page = int(
        min(
            max(get_float(request.args, "page", 1), 1),
            pages
        )
    )

    chunk = d.iloc[
        (page - 1) * per_page: page * per_page
    ][TABLE_COLS].copy()

    if HAS_TIME:
        chunk["time"] = chunk["time"].dt.strftime(
            "%Y-%m-%d %H:%M"
        )

    return jsonify(sanitize({

        "total": total,
        "page": page,
        "pages": pages,
        "per_page": per_page,

        "rows": chunk.to_dict("records")
    }))


# ============================================================
# 10. API DOWNLOAD CSV
# ============================================================

@app.get("/api/download")
def api_download():

    d = apply_filters(request.args)

    csv_data = d[TABLE_COLS].copy()

    if HAS_TIME:
        csv_data["time"] = (
            csv_data["time"]
            .dt.strftime("%Y-%m-%d %H:%M")
        )

    hasil_csv = csv_data.to_csv(index=False)

    return Response(

        hasil_csv,

        mimetype="text/csv",

        headers={
            "Content-Disposition":
            "attachment; filename=earthquake_filtered.csv"
        }
    )


# ============================================================
# 11. MENJALANKAN SERVER
# ============================================================

if __name__ == "__main__":

    print("=" * 55)
    print("       EARTHQUAKE ANALYTICS - FLASK")
    print("=" * 55)
    print(f"Total data gempa : {len(DF)}")
    print(f"Jumlah cluster   : {len(CLUSTER_LABELS)}")
    print("Server berjalan di http://127.0.0.1:5000")
    print("=" * 55)

    app.run(
        host="127.0.0.1",
        port=5000,
        debug=True
    )