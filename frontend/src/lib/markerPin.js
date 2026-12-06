import { galatFotoAset } from "./imageCompression";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MarkerDesignIcon from "../components/assets/MarkerDesignIcon";
import {
  Building2, Warehouse, House, Landmark, Monitor, Laptop, Printer, Camera,
  Router, Smartphone, Car, Truck, Bus, Bike, Armchair, Sofa, Archive,
  Package, Boxes, Wrench, Hammer, Plug, Zap, Lightbulb, Trees, Signpost,
  TrafficCone, Droplets,
  Hospital, School, University, Hotel, Store, Church, Factory, Tent,
  DoorOpen, Fence, Tablet, Keyboard, Mouse, Cpu, HardDrive, Server,
  Database, Wifi, Network, Usb, Cable, Battery, BatteryCharging, CircuitBoard,
  MemoryStick, Scan, Barcode, QrCode, Ship, Sailboat, Plane, TrainFront,
  TramFront, Ambulance, Forklift, Tractor, Construction, Container, BedDouble, Table2,
  LampDesk, LampFloor, LampCeiling, RockingChair, Blinds, BriefcaseBusiness, Drill, Nut,
  Bolt, Cog, Gauge, Weight, Power, Paintbrush, PaintRoller, Axe,
  Pickaxe, Ruler, Fuel, SquareParking, Milestone, Route, Map, MapPinned,
  Compass, Navigation, Dam, Waves, Mountain, Trash2, Recycle, Bath,
  ShowerHead, Refrigerator, WashingMachine, Microwave, CookingPot, Utensils, Coffee, CupSoda,
  AirVent, Fan, Heater, Tv, Radio, Speaker, Headphones, Mic,
  Video, Webcam, Projector, Music, Piano, Guitar, Film, Satellite,
  RadioTower, Antenna, KeyRound, Lock, Shield, Siren, FireExtinguisher, Cctv,
  ScanFace, Fingerprint, Bell, Flashlight, CircleAlert, LifeBuoy, Stethoscope, HeartPulse,
  Cross, Pill, Syringe, Microscope, TestTube, FlaskConical, Dna, Thermometer,
  Accessibility, FileText, Files, FolderOpen, ClipboardList, BookOpen, LibraryBig, NotebookPen,
  PenTool, Pencil, Calculator, CalendarDays, Mail, Inbox, Stamp, Scale,
  Gavel, Presentation, Sprout, Flower2, Leaf, TreePine, Shovel, Wheat,
  Fish, Bird, Rabbit, Dumbbell, Volleyball, Goal, Medal, Trophy,
  Timer, Binoculars, Backpack, Umbrella, Telescope,
  Building, Castle, HousePlus, HousePlug, HouseWifi, BrickWall, Cuboid, DoorClosed,
  PanelTop, Vault, BusFront, CarFront, CarTaxiFront, Caravan, CableCar, Rocket,
  ShipWheel, Anchor, TrainTrack, RailSymbol, PlaneTakeoff, PlaneLanding, Luggage, PackageOpen,
  PackageCheck, PackagePlus, PackageMinus, PackageSearch, TruckElectric, Computer, MonitorUp, MonitorCheck,
  MonitorDot, MonitorPlay, MonitorSmartphone, LaptopMinimal, MousePointer2, Touchpad, HdmiPort, EthernetPort,
  PanelsTopLeft, Cloud, CloudUpload, CloudDownload, ServerCog, ServerCrash, HardDriveDownload, HardDriveUpload,
  Microchip, Bot, Workflow, Braces, RulerDimensionLine, PencilRuler, DraftingCompass, TriangleRight,
  Navigation2, UtilityPole, PlugZap, Unplug, BatteryFull, BatteryLow, BatteryWarning, BatteryPlus,
  Wind, Magnet, Activity, Radar, ScanLine, Settings, Briefcase, Anvil,
  Scissors, Brush, Droplet, GlassWater, Bubbles, WavesLadder, Trash, LeafyGreen,
  Earth, EarthLock, TreeDeciduous, TreePalm, Sun, Moon, CloudRain, CloudDrizzle,
  CloudLightning, Snowflake, CloudSnow, CloudFog, Tornado, Rainbow, Sunrise, Sunset,
  Flame, FlameKindling, ThermometerSun, ThermometerSnowflake, UmbrellaOff, CloudSun, CloudMoon, Banknote,
  Coins, Wallet, CreditCard, Receipt, ReceiptText, ShoppingCart, ShoppingBasket, ShoppingBag,
  Tags, Tag, Ticket, PiggyBank, ChartColumn, ChartLine, ChartPie, ChartArea,
  TrendingUp, Percent, HandCoins, Palette, PencilLine, PenLine, Highlighter, Eraser,
  PaintBucket, SprayCan, Pipette, Ribbon, Frame, Image as ImageIcon, Images, NotepadText,
  Paperclip, StickyNote, Origami, WandSparkles, Gem, Flower, Puzzle, Apple,
  Banana, Cherry, Citrus, Grape, Carrot, Salad, Egg, Milk,
  Beef, FishSymbol, Sandwich, Pizza, Cake, Cookie, Croissant, Soup,
  Dessert, UtensilsCrossed, UserRound, UsersRound, ContactRound, IdCard, BadgeCheck, HardHat,
  BriefcaseConveyorBelt, Handshake, Headset, Baby, Footprints, Hand, HandHelping, Heart,
  Smile, Megaphone, Speech, MessageSquare, PhoneCall, Phone, Flag, FlagTriangleRight,
  Star, Circle, Square, Triangle, Diamond, Hexagon, Octagon, Pentagon,
  Target, Crosshair, LocateFixed, CircleCheck, CircleX, CircleHelp, Info, TriangleAlert,
  Ban, Bookmark, Shirt, Glasses, Watch, Crown, Dog, Cat,
  Rat, Turtle, Snail, Shrimp, Worm, PawPrint, Bug, Brain,
  Bone, Ear, Eye, HandHeart, HeartPlus, Bandage, PillBottle, VenetianMask,
  ScanHeart, TestTubes, Swords, Club, Spade, TentTree, MountainSnow, RollerCoaster,
  FerrisWheel, Drum, Drumstick,
} from "lucide-react";

// Katalog terkurasi; hanya komponen statis aplikasi, bukan SVG unggahan.
export const IKON_PIN = [
  ["building", "Gedung kantor", "Bangunan", Building2], ["warehouse", "Gudang", "Bangunan", Warehouse],
  ["house", "Rumah", "Bangunan", House], ["landmark", "Bangunan bersejarah", "Bangunan", Landmark],
  ["monitor", "Komputer monitor", "Elektronik", Monitor], ["laptop", "Laptop", "Elektronik", Laptop],
  ["printer", "Printer mesin cetak", "Elektronik", Printer], ["camera", "Kamera CCTV", "Elektronik", Camera],
  ["router", "Router jaringan WiFi", "Elektronik", Router], ["phone", "Telepon ponsel", "Elektronik", Smartphone],
  ["car", "Mobil", "Kendaraan", Car], ["truck", "Truk", "Kendaraan", Truck],
  ["bus", "Bus", "Kendaraan", Bus], ["bike", "Sepeda", "Kendaraan", Bike],
  ["armchair", "Kursi", "Perabot & barang", Armchair], ["sofa", "Sofa", "Perabot & barang", Sofa],
  ["archive", "Lemari arsip", "Perabot & barang", Archive], ["package", "Barang paket", "Perabot & barang", Package],
  ["boxes", "Persediaan kotak", "Perabot & barang", Boxes], ["wrench", "Perkakas servis", "Peralatan & utilitas", Wrench],
  ["hammer", "Palu", "Peralatan & utilitas", Hammer], ["plug", "Stopkontak listrik", "Peralatan & utilitas", Plug],
  ["zap", "Energi genset", "Peralatan & utilitas", Zap], ["lightbulb", "Lampu penerangan", "Peralatan & utilitas", Lightbulb],
  ["trees", "Pohon taman", "Kawasan & jalan", Trees], ["signpost", "Rambu penunjuk jalan", "Kawasan & jalan", Signpost],
  ["cone", "Kerucut lalu lintas", "Kawasan & jalan", TrafficCone], ["droplets", "Air saluran", "Kawasan & jalan", Droplets],
  ["hospital", "Rumah sakit klinik", "Bangunan", Hospital],
  ["school", "Sekolah", "Bangunan", School],
  ["university", "Universitas kampus", "Bangunan", University],
  ["hotel", "Hotel penginapan", "Bangunan", Hotel],
  ["store", "Toko kios", "Bangunan", Store],
  ["church", "Tempat ibadah", "Bangunan", Church],
  ["factory", "Pabrik industri", "Bangunan", Factory],
  ["tent", "Tenda pos", "Bangunan", Tent],
  ["door", "Pintu masuk", "Bangunan", DoorOpen],
  ["fence", "Pagar pembatas", "Bangunan", Fence],
  ["tablet", "Tablet", "Elektronik", Tablet],
  ["keyboard", "Papan ketik keyboard", "Elektronik", Keyboard],
  ["mouse", "Mouse komputer", "Elektronik", Mouse],
  ["cpu", "Prosesor CPU", "Elektronik", Cpu],
  ["harddrive", "Penyimpanan hard disk", "Elektronik", HardDrive],
  ["server", "Server", "Elektronik", Server],
  ["database", "Basis data", "Elektronik", Database],
  ["wifi", "WiFi nirkabel", "Elektronik", Wifi],
  ["network", "Jaringan komputer", "Elektronik", Network],
  ["usb", "USB flashdisk", "Elektronik", Usb],
  ["cable", "Kabel data", "Elektronik", Cable],
  ["battery", "Baterai", "Elektronik", Battery],
  ["charging", "Pengisi daya baterai", "Elektronik", BatteryCharging],
  ["circuit", "Papan sirkuit", "Elektronik", CircuitBoard],
  ["memory", "Memori RAM", "Elektronik", MemoryStick],
  ["scanner", "Pemindai scanner", "Elektronik", Scan],
  ["barcode", "Barcode", "Elektronik", Barcode],
  ["qrcode", "Kode QR", "Elektronik", QrCode],
  ["ship", "Kapal", "Kendaraan", Ship],
  ["sailboat", "Perahu layar", "Kendaraan", Sailboat],
  ["plane", "Pesawat", "Kendaraan", Plane],
  ["train", "Kereta api", "Kendaraan", TrainFront],
  ["tram", "Trem", "Kendaraan", TramFront],
  ["ambulance", "Ambulans", "Kendaraan", Ambulance],
  ["forklift", "Forklift", "Kendaraan", Forklift],
  ["tractor", "Traktor", "Kendaraan", Tractor],
  ["construction", "Alat konstruksi berat", "Kendaraan", Construction],
  ["container", "Kontainer", "Kendaraan", Container],
  ["bed", "Tempat tidur", "Perabot & barang", BedDouble],
  ["table", "Meja kerja", "Perabot & barang", Table2],
  ["desk", "Lampu meja", "Perabot & barang", LampDesk],
  ["floorlamp", "Lampu lantai", "Perabot & barang", LampFloor],
  ["ceilinglamp", "Lampu plafon", "Perabot & barang", LampCeiling],
  ["rockingchair", "Kursi goyang", "Perabot & barang", RockingChair],
  ["blinds", "Tirai jendela", "Perabot & barang", Blinds],
  ["briefcase", "Tas kantor koper", "Perabot & barang", BriefcaseBusiness],
  ["drill", "Bor listrik", "Peralatan & utilitas", Drill],
  ["nut", "Mur", "Peralatan & utilitas", Nut],
  ["bolt", "Baut", "Peralatan & utilitas", Bolt],
  ["cog", "Roda gigi mesin", "Peralatan & utilitas", Cog],
  ["gauge", "Alat ukur tekanan", "Peralatan & utilitas", Gauge],
  ["weight", "Timbangan beban", "Peralatan & utilitas", Weight],
  ["power", "Sakelar daya", "Peralatan & utilitas", Power],
  ["paintbrush", "Kuas cat", "Peralatan & utilitas", Paintbrush],
  ["paintroller", "Rol pengecatan", "Peralatan & utilitas", PaintRoller],
  ["axe", "Kapak", "Peralatan & utilitas", Axe],
  ["pickaxe", "Beliung", "Peralatan & utilitas", Pickaxe],
  ["ruler", "Penggaris meteran", "Peralatan & utilitas", Ruler],
  ["fuel", "Pompa bahan bakar", "Peralatan & utilitas", Fuel],
  ["parking", "Parkir kendaraan", "Kawasan & jalan", SquareParking],
  ["milestone", "Patok kilometer", "Kawasan & jalan", Milestone],
  ["route", "Jalur rute", "Kawasan & jalan", Route],
  ["map", "Peta kawasan", "Kawasan & jalan", Map],
  ["mappin", "Titik lokasi", "Kawasan & jalan", MapPinned],
  ["compass", "Kompas", "Kawasan & jalan", Compass],
  ["navigation", "Arah navigasi", "Kawasan & jalan", Navigation],
  ["dam", "Bendungan", "Kawasan & jalan", Dam],
  ["waves", "Sungai laut perairan", "Kawasan & jalan", Waves],
  ["mountain", "Gunung perbukitan", "Kawasan & jalan", Mountain],
  ["trash", "Tempat sampah", "Kawasan & jalan", Trash2],
  ["recycle", "Daur ulang", "Kawasan & jalan", Recycle],
  ["bath", "Bak mandi", "Rumah tangga", Bath],
  ["shower", "Pancuran kamar mandi", "Rumah tangga", ShowerHead],
  ["fridge", "Kulkas", "Rumah tangga", Refrigerator],
  ["washer", "Mesin cuci", "Rumah tangga", WashingMachine],
  ["microwave", "Microwave pemanas makanan", "Rumah tangga", Microwave],
  ["cookingpot", "Panci memasak", "Rumah tangga", CookingPot],
  ["utensils", "Alat makan", "Rumah tangga", Utensils],
  ["coffee", "Mesin kopi cangkir", "Rumah tangga", Coffee],
  ["cup", "Gelas minum", "Rumah tangga", CupSoda],
  ["ac", "AC pendingin udara", "Rumah tangga", AirVent],
  ["fan", "Kipas angin", "Rumah tangga", Fan],
  ["heater", "Pemanas ruangan", "Rumah tangga", Heater],
  ["tv", "Televisi TV", "Komunikasi & multimedia", Tv],
  ["radio", "Radio", "Komunikasi & multimedia", Radio],
  ["speaker", "Pengeras suara speaker", "Komunikasi & multimedia", Speaker],
  ["headphones", "Headphone headset", "Komunikasi & multimedia", Headphones],
  ["microphone", "Mikrofon", "Komunikasi & multimedia", Mic],
  ["video", "Kamera video", "Komunikasi & multimedia", Video],
  ["webcam", "Webcam", "Komunikasi & multimedia", Webcam],
  ["projector", "Proyektor", "Komunikasi & multimedia", Projector],
  ["music", "Audio musik", "Komunikasi & multimedia", Music],
  ["piano", "Piano", "Komunikasi & multimedia", Piano],
  ["guitar", "Gitar", "Komunikasi & multimedia", Guitar],
  ["film", "Film rekaman", "Komunikasi & multimedia", Film],
  ["satellite", "Satelit", "Komunikasi & multimedia", Satellite],
  ["radiotower", "Menara radio BTS", "Komunikasi & multimedia", RadioTower],
  ["antenna", "Antena", "Komunikasi & multimedia", Antenna],
  ["key", "Kunci", "Keamanan", KeyRound],
  ["lock", "Gembok", "Keamanan", Lock],
  ["shield", "Perisai keamanan", "Keamanan", Shield],
  ["siren", "Sirene alarm", "Keamanan", Siren],
  ["extinguisher", "APAR pemadam api", "Keamanan", FireExtinguisher],
  ["cctv", "Kamera pengawas CCTV", "Keamanan", Cctv],
  ["facescan", "Pemindai wajah", "Keamanan", ScanFace],
  ["fingerprint", "Pemindai sidik jari", "Keamanan", Fingerprint],
  ["bell", "Bel", "Keamanan", Bell],
  ["flashlight", "Senter", "Keamanan", Flashlight],
  ["alert", "Peringatan bahaya", "Keamanan", CircleAlert],
  ["lifebuoy", "Pelampung keselamatan", "Keamanan", LifeBuoy],
  ["stethoscope", "Stetoskop", "Kesehatan & laboratorium", Stethoscope],
  ["heart", "Monitor denyut jantung", "Kesehatan & laboratorium", HeartPulse],
  ["cross", "Perlengkapan medis P3K", "Kesehatan & laboratorium", Cross],
  ["pill", "Obat kapsul", "Kesehatan & laboratorium", Pill],
  ["syringe", "Alat suntik", "Kesehatan & laboratorium", Syringe],
  ["microscope", "Mikroskop", "Kesehatan & laboratorium", Microscope],
  ["testtube", "Tabung reaksi", "Kesehatan & laboratorium", TestTube],
  ["flask", "Labu laboratorium", "Kesehatan & laboratorium", FlaskConical],
  ["dna", "Analisis DNA", "Kesehatan & laboratorium", Dna],
  ["thermometer", "Termometer suhu", "Kesehatan & laboratorium", Thermometer],
  ["accessibility", "Akses disabilitas", "Kesehatan & laboratorium", Accessibility],
  ["document", "Dokumen surat", "Dokumen & administrasi", FileText],
  ["files", "Berkas dokumen", "Dokumen & administrasi", Files],
  ["folder", "Map folder", "Dokumen & administrasi", FolderOpen],
  ["clipboard", "Papan daftar periksa", "Dokumen & administrasi", ClipboardList],
  ["book", "Buku", "Dokumen & administrasi", BookOpen],
  ["library", "Perpustakaan", "Dokumen & administrasi", LibraryBig],
  ["notebook", "Buku catatan", "Dokumen & administrasi", NotebookPen],
  ["pen", "Pena", "Dokumen & administrasi", PenTool],
  ["pencil", "Pensil", "Dokumen & administrasi", Pencil],
  ["calculator", "Kalkulator", "Dokumen & administrasi", Calculator],
  ["calendar", "Kalender", "Dokumen & administrasi", CalendarDays],
  ["mail", "Surat pos", "Dokumen & administrasi", Mail],
  ["inbox", "Kotak surat", "Dokumen & administrasi", Inbox],
  ["stamp", "Stempel", "Dokumen & administrasi", Stamp],
  ["scale", "Neraca timbangan", "Dokumen & administrasi", Scale],
  ["gavel", "Palu sidang", "Dokumen & administrasi", Gavel],
  ["presentation", "Papan presentasi", "Dokumen & administrasi", Presentation],
  ["sprout", "Bibit tanaman", "Pertanian & alam", Sprout],
  ["flower", "Bunga", "Pertanian & alam", Flower2],
  ["leaf", "Daun vegetasi", "Pertanian & alam", Leaf],
  ["pine", "Pohon pinus", "Pertanian & alam", TreePine],
  ["shovel", "Sekop", "Pertanian & alam", Shovel],
  ["wheat", "Padi gandum", "Pertanian & alam", Wheat],
  ["fish", "Ikan", "Pertanian & alam", Fish],
  ["bird", "Burung", "Pertanian & alam", Bird],
  ["rabbit", "Kelinci", "Pertanian & alam", Rabbit],
  ["dumbbell", "Alat olahraga beban", "Olahraga & lapangan", Dumbbell],
  ["volleyball", "Bola voli", "Olahraga & lapangan", Volleyball],
  ["goal", "Gawang", "Olahraga & lapangan", Goal],
  ["medal", "Medali", "Olahraga & lapangan", Medal],
  ["trophy", "Piala", "Olahraga & lapangan", Trophy],
  ["timer", "Stopwatch pengukur waktu", "Olahraga & lapangan", Timer],
  ["binoculars", "Teropong", "Olahraga & lapangan", Binoculars],
  ["backpack", "Ransel", "Olahraga & lapangan", Backpack],
  ["umbrella", "Payung", "Olahraga & lapangan", Umbrella],
  ["telescope", "Teleskop", "Olahraga & lapangan", Telescope],
  ["buildinglow", "Bangunan rendah", "Bangunan", Building],
  ["castle", "Benteng kastel", "Bangunan", Castle],
  ["houseplus", "Rumah layanan", "Bangunan", HousePlus],
  ["houseplug", "Rumah kelistrikan", "Bangunan", HousePlug],
  ["housewifi", "Rumah jaringan", "Bangunan", HouseWifi],
  ["bricks", "Dinding bata", "Bangunan", BrickWall],
  ["cuboid", "Bangunan balok", "Bangunan", Cuboid],
  ["doorclosed", "Pintu tertutup", "Bangunan", DoorClosed],
  ["paneldoor", "Panel bangunan", "Bangunan", PanelTop],
  ["vault", "Brankas ruang penyimpanan", "Bangunan", Vault],
  ["busfront", "Bus tampak depan", "Transportasi & logistik", BusFront],
  ["carfront", "Mobil tampak depan", "Transportasi & logistik", CarFront],
  ["taxi", "Taksi", "Transportasi & logistik", CarTaxiFront],
  ["caravan", "Karavan", "Transportasi & logistik", Caravan],
  ["cablecar", "Kereta gantung", "Transportasi & logistik", CableCar],
  ["rocket", "Roket", "Transportasi & logistik", Rocket],
  ["shipwheel", "Kemudi kapal", "Transportasi & logistik", ShipWheel],
  ["anchor", "Jangkar", "Transportasi & logistik", Anchor],
  ["traintrack", "Rel kereta", "Transportasi & logistik", TrainTrack],
  ["railway", "Rel lintasan", "Transportasi & logistik", RailSymbol],
  ["planestart", "Landasan keberangkatan", "Transportasi & logistik", PlaneTakeoff],
  ["planeland", "Landasan kedatangan", "Transportasi & logistik", PlaneLanding],
  ["luggage", "Koper perjalanan", "Transportasi & logistik", Luggage],
  ["packageopen", "Paket terbuka", "Transportasi & logistik", PackageOpen],
  ["packagecheck", "Paket diterima", "Transportasi & logistik", PackageCheck],
  ["packageplus", "Penerimaan barang", "Transportasi & logistik", PackagePlus],
  ["packageout", "Pengeluaran barang", "Transportasi & logistik", PackageMinus],
  ["packagefind", "Pemeriksaan paket", "Transportasi & logistik", PackageSearch],
  ["truckelectric", "Truk listrik", "Transportasi & logistik", TruckElectric],
  ["pcase", "Casing komputer", "Komputer & jaringan", Computer],
  ["monitorup", "Monitor unggah", "Komputer & jaringan", MonitorUp],
  ["monitorcheck", "Monitor terverifikasi", "Komputer & jaringan", MonitorCheck],
  ["monitordot", "Monitor aktif", "Komputer & jaringan", MonitorDot],
  ["monitorplay", "Monitor pemutar", "Komputer & jaringan", MonitorPlay],
  ["monitorphone", "Monitor dan ponsel", "Komputer & jaringan", MonitorSmartphone],
  ["laptopminimal", "Laptop tipis", "Komputer & jaringan", LaptopMinimal],
  ["mousepointer", "Penunjuk mouse", "Komputer & jaringan", MousePointer2],
  ["touchpad", "Touchpad", "Komputer & jaringan", Touchpad],
  ["hdmi", "Port HDMI", "Komputer & jaringan", HdmiPort],
  ["ethernet", "Port ethernet", "Komputer & jaringan", EthernetPort],
  ["webpanel", "Panel web", "Komputer & jaringan", PanelsTopLeft],
  ["cloud", "Komputasi awan", "Komputer & jaringan", Cloud],
  ["cloudupload", "Unggah awan", "Komputer & jaringan", CloudUpload],
  ["clouddownload", "Unduh awan", "Komputer & jaringan", CloudDownload],
  ["servercog", "Server pengaturan", "Komputer & jaringan", ServerCog],
  ["servercrash", "Server gangguan", "Komputer & jaringan", ServerCrash],
  ["harddiskdown", "Hard disk unduh", "Komputer & jaringan", HardDriveDownload],
  ["harddiskup", "Hard disk unggah", "Komputer & jaringan", HardDriveUpload],
  ["pcchip", "Chip komputer", "Komputer & jaringan", Microchip],
  ["bot", "Robot", "Komputer & jaringan", Bot],
  ["workflow", "Alur sistem", "Komputer & jaringan", Workflow],
  ["braces", "Perangkat lunak", "Komputer & jaringan", Braces],
  ["caliper", "Pengukur dimensi", "Alat ukur & kelistrikan", RulerDimensionLine],
  ["rulerpen", "Alat ukur dan pensil", "Alat ukur & kelistrikan", PencilRuler],
  ["draftcompass", "Jangka gambar", "Alat ukur & kelistrikan", DraftingCompass],
  ["trianglemeasure", "Penggaris segitiga", "Alat ukur & kelistrikan", TriangleRight],
  ["compassmeasure", "Pengukur navigasi", "Alat ukur & kelistrikan", Navigation2],
  ["electricpole", "Tiang listrik", "Alat ukur & kelistrikan", UtilityPole],
  ["electricplug", "Steker arus listrik", "Alat ukur & kelistrikan", PlugZap],
  ["electricunplug", "Steker terlepas", "Alat ukur & kelistrikan", Unplug],
  ["batteryfull", "Baterai penuh", "Alat ukur & kelistrikan", BatteryFull],
  ["batterylow", "Baterai lemah", "Alat ukur & kelistrikan", BatteryLow],
  ["batterywarning", "Baterai peringatan", "Alat ukur & kelistrikan", BatteryWarning],
  ["batterypack", "Baterai cadangan", "Alat ukur & kelistrikan", BatteryPlus],
  ["wind", "Angin", "Cuaca & kebencanaan", Wind],
  ["magnet", "Magnet", "Alat ukur & kelistrikan", Magnet],
  ["testelectric", "Pengukur arus", "Alat ukur & kelistrikan", Activity],
  ["radar", "Radar", "Alat ukur & kelistrikan", Radar],
  ["scanline", "Pemindai garis", "Alat ukur & kelistrikan", ScanLine],
  ["settings", "Pengaturan mesin", "Alat ukur & kelistrikan", Settings],
  ["toolcase", "Kotak perkakas", "Alat ukur & kelistrikan", Briefcase],
  ["anvil", "Landasan besi", "Alat ukur & kelistrikan", Anvil],
  ["scissors", "Gunting", "Alat ukur & kelistrikan", Scissors],
  ["brushclean", "Sikat pembersih", "Alat ukur & kelistrikan", Brush],
  ["droplet", "Tetes air", "Air & lingkungan", Droplet],
  ["glasswater", "Gelas air", "Air & lingkungan", GlassWater],
  ["bubbles", "Gelembung udara", "Air & lingkungan", Bubbles],
  ["wavesladder", "Tangga kolam renang", "Air & lingkungan", WavesLadder],
  ["recyclebin", "Tempat daur ulang", "Air & lingkungan", Trash],
  ["leafcircle", "Lingkungan hijau", "Air & lingkungan", LeafyGreen],
  ["earth", "Bumi", "Air & lingkungan", Earth],
  ["earthlock", "Kawasan lindung", "Air & lingkungan", EarthLock],
  ["treesdeciduous", "Pohon rindang", "Air & lingkungan", TreeDeciduous],
  ["palm", "Pohon palem", "Air & lingkungan", TreePalm],
  ["sun", "Matahari", "Cuaca & kebencanaan", Sun],
  ["moon", "Bulan", "Cuaca & kebencanaan", Moon],
  ["rain", "Hujan", "Cuaca & kebencanaan", CloudRain],
  ["drizzle", "Gerimis", "Cuaca & kebencanaan", CloudDrizzle],
  ["lightning", "Petir", "Cuaca & kebencanaan", CloudLightning],
  ["snow", "Salju", "Cuaca & kebencanaan", Snowflake],
  ["cloudsnow", "Hujan salju", "Cuaca & kebencanaan", CloudSnow],
  ["cloudfog", "Kabut", "Cuaca & kebencanaan", CloudFog],
  ["tornado", "Angin puting beliung", "Cuaca & kebencanaan", Tornado],
  ["rainbow", "Pelangi", "Cuaca & kebencanaan", Rainbow],
  ["sunrise", "Matahari terbit", "Cuaca & kebencanaan", Sunrise],
  ["sunset", "Matahari terbenam", "Cuaca & kebencanaan", Sunset],
  ["flame", "Api kebakaran", "Cuaca & kebencanaan", Flame],
  ["flamekindling", "Api unggun", "Cuaca & kebencanaan", FlameKindling],
  ["thermohigh", "Suhu tinggi", "Cuaca & kebencanaan", ThermometerSun],
  ["thermolow", "Suhu rendah", "Cuaca & kebencanaan", ThermometerSnowflake],
  ["umbrellaopen", "Payung tertutup", "Cuaca & kebencanaan", UmbrellaOff],
  ["cloudsun", "Cerah berawan", "Cuaca & kebencanaan", CloudSun],
  ["cloudmoon", "Malam berawan", "Cuaca & kebencanaan", CloudMoon],
  ["banknote", "Uang kertas", "Keuangan & perdagangan", Banknote],
  ["coins", "Uang koin", "Keuangan & perdagangan", Coins],
  ["wallet", "Dompet", "Keuangan & perdagangan", Wallet],
  ["creditcard", "Kartu pembayaran", "Keuangan & perdagangan", CreditCard],
  ["receipt", "Kuitansi", "Keuangan & perdagangan", Receipt],
  ["receipttax", "Kuitansi pajak", "Keuangan & perdagangan", ReceiptText],
  ["shoppingcart", "Troli belanja", "Keuangan & perdagangan", ShoppingCart],
  ["basket", "Keranjang belanja", "Keuangan & perdagangan", ShoppingBasket],
  ["shoppingbag", "Tas belanja", "Keuangan & perdagangan", ShoppingBag],
  ["tags", "Label barang", "Keuangan & perdagangan", Tags],
  ["tag", "Label identitas", "Keuangan & perdagangan", Tag],
  ["ticket", "Tiket", "Keuangan & perdagangan", Ticket],
  ["piggybank", "Celengan", "Keuangan & perdagangan", PiggyBank],
  ["chartcolumn", "Grafik kolom", "Keuangan & perdagangan", ChartColumn],
  ["chartline", "Grafik garis", "Keuangan & perdagangan", ChartLine],
  ["chartpie", "Grafik lingkaran", "Keuangan & perdagangan", ChartPie],
  ["chartarea", "Grafik area", "Keuangan & perdagangan", ChartArea],
  ["trendingup", "Tren naik", "Keuangan & perdagangan", TrendingUp],
  ["percent", "Persentase", "Keuangan & perdagangan", Percent],
  ["handcoins", "Penyerahan pembayaran", "Keuangan & perdagangan", HandCoins],
  ["palette", "Palet warna", "Seni & perlengkapan", Palette],
  ["pencilpaint", "Pensil gambar", "Seni & perlengkapan", PencilLine],
  ["penline", "Pena garis", "Seni & perlengkapan", PenLine],
  ["highlighter", "Pena penanda", "Seni & perlengkapan", Highlighter],
  ["eraser", "Penghapus", "Seni & perlengkapan", Eraser],
  ["paintbucket", "Ember cat", "Seni & perlengkapan", PaintBucket],
  ["spraycan", "Kaleng semprot", "Seni & perlengkapan", SprayCan],
  ["pipette", "Pipet warna", "Seni & perlengkapan", Pipette],
  ["ribbon", "Pita", "Seni & perlengkapan", Ribbon],
  ["frame", "Bingkai", "Seni & perlengkapan", Frame],
  ["image", "Gambar", "Seni & perlengkapan", ImageIcon],
  ["images", "Kumpulan gambar", "Seni & perlengkapan", Images],
  ["notepad", "Buku sketsa", "Seni & perlengkapan", NotepadText],
  ["paperclip", "Penjepit kertas", "Seni & perlengkapan", Paperclip],
  ["sticky", "Catatan tempel", "Seni & perlengkapan", StickyNote],
  ["origami", "Origami", "Seni & perlengkapan", Origami],
  ["wand", "Tongkat dekorasi", "Seni & perlengkapan", WandSparkles],
  ["gem", "Batu permata", "Seni & perlengkapan", Gem],
  ["flowerart", "Hiasan bunga", "Seni & perlengkapan", Flower],
  ["puzzle", "Puzzle", "Seni & perlengkapan", Puzzle],
  ["apple", "Apel", "Pangan & dapur", Apple],
  ["banana", "Pisang", "Pangan & dapur", Banana],
  ["cherry", "Ceri", "Pangan & dapur", Cherry],
  ["citrus", "Jeruk", "Pangan & dapur", Citrus],
  ["grape", "Anggur", "Pangan & dapur", Grape],
  ["carrot", "Wortel", "Pangan & dapur", Carrot],
  ["salad", "Salad", "Pangan & dapur", Salad],
  ["egg", "Telur", "Pangan & dapur", Egg],
  ["milk", "Susu", "Pangan & dapur", Milk],
  ["beef", "Daging", "Pangan & dapur", Beef],
  ["fishfood", "Ikan konsumsi", "Pangan & dapur", FishSymbol],
  ["sandwich", "Roti isi", "Pangan & dapur", Sandwich],
  ["pizza", "Piza", "Pangan & dapur", Pizza],
  ["cake", "Kue", "Pangan & dapur", Cake],
  ["cookie", "Biskuit", "Pangan & dapur", Cookie],
  ["croissant", "Roti croissant", "Pangan & dapur", Croissant],
  ["souppot", "Sup", "Pangan & dapur", Soup],
  ["dessert", "Hidangan penutup", "Pangan & dapur", Dessert],
  ["kitchenknife", "Alat makan silang", "Pangan & dapur", UtensilsCrossed],
  ["person", "Orang", "Orang & layanan", UserRound],
  ["users", "Kelompok orang", "Orang & layanan", UsersRound],
  ["contact", "Kartu kontak", "Orang & layanan", ContactRound],
  ["idcard", "Kartu identitas", "Orang & layanan", IdCard],
  ["badgeid", "Lencana identitas", "Orang & layanan", BadgeCheck],
  ["hardhat", "Helm keselamatan", "Orang & layanan", HardHat],
  ["briefcasework", "Pemeriksaan bagasi", "Transportasi & logistik", BriefcaseConveyorBelt],
  ["handshake", "Kerja sama", "Orang & layanan", Handshake],
  ["helpdesk", "Meja layanan", "Orang & layanan", Headset],
  ["baby", "Bayi", "Orang & layanan", Baby],
  ["footprints", "Jejak kaki", "Orang & layanan", Footprints],
  ["hand", "Tangan", "Orang & layanan", Hand],
  ["handhelp", "Bantuan", "Orang & layanan", HandHelping],
  ["heartlove", "Kepedulian", "Orang & layanan", Heart],
  ["smile", "Kepuasan layanan", "Orang & layanan", Smile],
  ["megaphone", "Pengumuman", "Orang & layanan", Megaphone],
  ["speech", "Percakapan", "Orang & layanan", Speech],
  ["message", "Pesan", "Orang & layanan", MessageSquare],
  ["phonecall", "Panggilan telepon", "Orang & layanan", PhoneCall],
  ["phoneclassic", "Pesawat telepon", "Orang & layanan", Phone],
  ["flag", "Bendera", "Simbol & penanda", Flag],
  ["flagtri", "Bendera segitiga", "Simbol & penanda", FlagTriangleRight],
  ["star", "Bintang", "Simbol & penanda", Star],
  ["circle", "Lingkaran", "Simbol & penanda", Circle],
  ["square", "Persegi", "Simbol & penanda", Square],
  ["triangle", "Segitiga", "Simbol & penanda", Triangle],
  ["diamond", "Belah ketupat", "Simbol & penanda", Diamond],
  ["hexagon", "Segi enam", "Simbol & penanda", Hexagon],
  ["octagon", "Segi delapan", "Simbol & penanda", Octagon],
  ["pentagon", "Segi lima", "Simbol & penanda", Pentagon],
  ["target", "Target sasaran", "Simbol & penanda", Target],
  ["crosshair", "Bidik silang", "Simbol & penanda", Crosshair],
  ["locate", "Lokasi presisi", "Simbol & penanda", LocateFixed],
  ["check", "Centang", "Simbol & penanda", CircleCheck],
  ["crossmark", "Tanda silang", "Simbol & penanda", CircleX],
  ["question", "Tanda tanya", "Simbol & penanda", CircleHelp],
  ["info", "Informasi", "Simbol & penanda", Info],
  ["warningtriangle", "Peringatan segitiga", "Simbol & penanda", TriangleAlert],
  ["ban", "Larangan", "Simbol & penanda", Ban],
  ["bookmark", "Penanda buku", "Simbol & penanda", Bookmark],
  ["shirt", "Baju kemeja", "Pakaian & perlengkapan pribadi", Shirt],
  ["glasses", "Kacamata", "Pakaian & perlengkapan pribadi", Glasses],
  ["watch", "Jam tangan", "Pakaian & perlengkapan pribadi", Watch],
  ["crown", "Mahkota", "Seni & perlengkapan", Crown],
  ["dog", "Anjing", "Hewan & peternakan", Dog],
  ["cat", "Kucing", "Hewan & peternakan", Cat],
  ["rat", "Tikus", "Hewan & peternakan", Rat],
  ["turtle", "Kura-kura", "Hewan & peternakan", Turtle],
  ["snail", "Siput", "Hewan & peternakan", Snail],
  ["shrimp", "Udang", "Hewan & peternakan", Shrimp],
  ["worm", "Cacing", "Hewan & peternakan", Worm],
  ["paw", "Jejak hewan", "Hewan & peternakan", PawPrint],
  ["bug", "Serangga", "Hewan & peternakan", Bug],
  ["brain", "Otak", "Kesehatan & laboratorium", Brain],
  ["bone", "Tulang", "Kesehatan & laboratorium", Bone],
  ["ear", "Telinga", "Kesehatan & laboratorium", Ear],
  ["eye", "Mata", "Kesehatan & laboratorium", Eye],
  ["handheart", "Layanan perawatan", "Kesehatan & laboratorium", HandHeart],
  ["heartplus", "Kesehatan tambahan", "Kesehatan & laboratorium", HeartPlus],
  ["bandage", "Perban", "Kesehatan & laboratorium", Bandage],
  ["pillbottle", "Botol obat", "Kesehatan & laboratorium", PillBottle],
  ["venetianmask", "Topeng pertunjukan", "Seni & perlengkapan", VenetianMask],
  ["scanheart", "Pemindai jantung", "Kesehatan & laboratorium", ScanHeart],
  ["testtubes", "Rak tabung reaksi", "Kesehatan & laboratorium", TestTubes],
  ["swords", "Pedang olahraga", "Olahraga & lapangan", Swords],
  ["club", "Simbol kartu keriting", "Simbol & penanda", Club],
  ["spade", "Simbol kartu sekop", "Simbol & penanda", Spade],
  ["tenttree", "Tenda perkemahan", "Olahraga & lapangan", TentTree],
  ["mountainsnow", "Gunung bersalju", "Olahraga & lapangan", MountainSnow],
  ["rollercoaster", "Wahana permainan", "Olahraga & lapangan", RollerCoaster],
  ["ferriswheel", "Bianglala", "Olahraga & lapangan", FerrisWheel],
  ["drum", "Drum", "Komunikasi & multimedia", Drum],
  ["drumstick", "Paha ayam", "Pangan & dapur", Drumstick],
  ["designpin", "Desain marker pin", "Simbol & penanda", MarkerDesignIcon],
].map(([id, nama, kategori, Icon]) => ({ id, nama, kategori, Icon }));
export const KATEGORI_PIN = [...new Set(IKON_PIN.map((i) => i.kategori))];
// SVG tiap ikon dibuat SAAT DIBUTUHKAN lalu disimpan. Dulu ±400 ikon dirender
// lewat renderToStaticMarkup ketika modul dievaluasi — modul ini ikut dimuat
// setiap dashboard dibuka (lewat form aset), padahal peta & editor pin hanya
// memakai beberapa ikon. Terukur ±77 ms CPU tiap pembukaan dashboard pada CPU
// 4× lebih lambat (setara HP kelas menengah), hilang dengan render malas.
// Objek biasa, BUKAN `new Map()`: `Map` di berkas ini adalah ikon lucide.
const IKON_PER_ID = Object.fromEntries(IKON_PIN.map(({ id, Icon }) => [id, Icon]));
const SVG_TERSIMPAN = Object.create(null);
export function svgIkonPin(id) {
  if (!Object.prototype.hasOwnProperty.call(IKON_PER_ID, id)) return "";
  if (!(id in SVG_TERSIMPAN)) {
    SVG_TERSIMPAN[id] = renderToStaticMarkup(React.createElement(IKON_PER_ID[id],
      { width: 18, height: 18, strokeWidth: 2, "aria-hidden": true }));
  }
  return SVG_TERSIMPAN[id];
}
export const PIN_BAWAAN = { v: 1, mode: "icon", icon: "package", text: "A", image: "",
  circle: true, circleColor: "#ffffff", strokeColor: "#334155", strokeWidth: 1, iconColor: "#0f172a" };
const warna = (v, fallback) => /^#[0-9a-f]{6}$/i.test(v || "") ? v : fallback;
const gambarAman = (v) => typeof v === "string" && v.length <= 13358 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

export function bacaMarkerPin(value) {
  try {
    if (!value || typeof value !== "string" || value.length > 14000) return null;
    const r = JSON.parse(value);
    if (!r || r.v !== 1 || !["icon", "text", "custom"].includes(r.mode)) return null;
    if (r.mode === "custom" && !gambarAman(r.image)) return null;
    return { ...PIN_BAWAAN, mode: r.mode, icon: Object.prototype.hasOwnProperty.call(IKON_PER_ID, r.icon) ? r.icon : "package",
      text: /^[A-Za-z0-9]{1,3}$/.test(r.text || "") ? r.text : "A", image: r.mode === "custom" ? r.image : "",
      circle: r.circle !== false, circleColor: warna(r.circleColor, PIN_BAWAAN.circleColor),
      strokeColor: warna(r.strokeColor, PIN_BAWAAN.strokeColor), iconColor: warna(r.iconColor, PIN_BAWAAN.iconColor),
      strokeWidth: [0, 1, 2, 3].includes(r.strokeWidth) ? r.strokeWidth : 1 };
  } catch { return null; }
}

export function cariIkonPin(query, kategori = "Semua") {
  const terms = String(query || "").trim().toLocaleLowerCase("id-ID").split(/\s+/).filter(Boolean);
  return IKON_PIN.filter((i) => (kategori === "Semua" || i.kategori === kategori)
    && terms.every((t) => `${i.nama} ${i.kategori} ${i.id}`.toLocaleLowerCase("id-ID").includes(t)));
}

// Mengembalikan opsi divIcon, dipakai peta internal, publik, dan pratinjau.
// Seluruh interpolasi berasal dari allowlist di atas, bukan HTML/URL pengguna.
export function opsiPinDesain(value, { color = "#64748b", selected = false, complete = false, hasPhoto = false, badge = 0 } = {}) {
  const d = bacaMarkerPin(value);
  if (!d) return null;
  const isi = d.mode === "custom" ? `<img src="${d.image}" alt="" style="width:18px;height:18px;object-fit:contain"/>`
    : d.mode === "text" ? `<span style="font:800 ${d.text.length > 2 ? 10 : 13}px/1 system-ui,sans-serif">${d.text}</span>` : svgIkonPin(d.icon);
  const ring = selected ? "#f59e0b" : complete ? "#16a34a" : "#ffffff";
  const count = Number.isFinite(Number(badge)) ? Math.max(0, Math.min(99, Math.floor(Number(badge)))) : 0;
  // Leaflet memberi SEMUA svg di map-pane z-index:200. Lapisan lokal harus
  // eksplisit; bila tidak, badan pin menutupi huruf, lingkaran, dan gambar.
  return { className: "aman-pin-desain", iconSize: [36, 44], iconAnchor: [18, 44], popupAnchor: [0, -40],
    html: `<div style="position:relative;width:36px;height:44px;filter:drop-shadow(0 1px 2px #0006)">
      <svg width="36" height="44" viewBox="0 0 36 44" style="position:absolute;inset:0;overflow:visible;z-index:0"><path d="M18 1C8.6 1 1 8.6 1 18c0 11 17 25 17 25s17-14 17-25C35 8.6 27.4 1 18 1Z" fill="${warna(color, "#64748b")}" stroke="${ring}" stroke-width="${selected ? 3 : 2}"/></svg>
      <div style="position:absolute;z-index:1;left:6px;top:6px;width:24px;height:24px;box-sizing:border-box;border-radius:50%;display:flex;align-items:center;justify-content:center;color:${d.iconColor};background:${d.circle ? d.circleColor : "transparent"};border:${d.strokeWidth}px solid ${d.strokeColor}">${isi}</div>
      ${selected ? '<span style="position:absolute;z-index:2;left:-5px;bottom:1px;border-radius:50%;background:#f59e0b;color:#fff;border:1px solid #fff;font:700 12px/16px system-ui;width:16px;text-align:center">✓</span>' : ""}
      ${hasPhoto ? `<span data-marker-badge="photo" style="position:absolute;z-index:2;top:-4px;right:-4px;width:14px;height:14px;box-sizing:border-box;border-radius:50%;background:#0f172a;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center">
        <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
      </span>` : ""}
      ${count ? `<span data-marker-badge="comment" style="position:absolute;z-index:2;${hasPhoto ? "left:-6px" : "right:-5px"};top:-5px;border-radius:8px;background:#2563eb;color:#fff;border:1.5px solid #fff;padding:1px 3px;font:700 9px/12px system-ui;display:flex;align-items:center;gap:1px">
        <svg width="7" height="7" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>${count > 9 ? "9+" : count}</span>` : ""}
    </div>` };
}

export async function siapkanIkonPin(file, { maksByte = 10000, maksInputMB = 2, maksDimensi = 4096, fotoAset = false } = {}) {
  if (fotoAset) {
    const galat = galatFotoAset(file);
    if (galat) throw new Error(galat);
  } else if (!file || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Pilih gambar PNG, JPEG, atau WebP (bukan SVG/GIF).");
  if (!fotoAset && file.size > maksInputMB * 1024 * 1024) throw new Error(`Ukuran ikon maksimal ${maksInputMB} MB.`);
  const url = URL.createObjectURL(file);
  let bitmap;
  try {
    if (fotoAset && typeof createImageBitmap === "function") {
      try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { /* fallback ke decoder browser */ }
    }
    const img = bitmap || await new Promise((resolve, reject) => {
      const el = new Image(); el.onload = () => resolve(el); el.onerror = () => reject(new Error("Gambar tidak dapat dibaca oleh peramban.")); el.src = url;
    });
    const lebar = bitmap?.width ?? img.naturalWidth, tinggi = bitmap?.height ?? img.naturalHeight;
    if (!lebar || !tinggi || lebar > maksDimensi || tinggi > maksDimensi) {
      throw new Error(`Dimensi ikon maksimal ${maksDimensi}×${maksDimensi} piksel.`);
    }
    const canvas = document.createElement("canvas"); canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Peramban tidak dapat menyiapkan ikon.");
    const skala = 56 / Math.max(lebar, tinggi);
    const w = lebar * skala, h = tinggi * skala;
    ctx.drawImage(img, (64 - w) / 2, (64 - h) / 2, w, h);
    let data = canvas.toDataURL("image/png");
    const cukupKecil = v => gambarAman(v) && v.length <= 22 + 4 * Math.floor(maksByte / 3);
    if (maksByte < 10000 && !cukupKecil(data)) {
      const kecil = document.createElement("canvas");
      // Gambar rambu dibaca pada ukuran kecil. Simpan detail yang terlihat
      // pada marker dengan menurunkan resolusi sebelum membesarkan kanvas PNG.
      for (const ukuran of [36, 24, 16]) {
        kecil.width = ukuran; kecil.height = ukuran;
        kecil.getContext("2d").drawImage(img, (64 - w) * ukuran / 128, (64 - h) * ukuran / 128,
          w * ukuran / 64, h * ukuran / 64);
        ctx.clearRect(0, 0, 64, 64);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(kecil, 0, 0, 64, 64);
        data = canvas.toDataURL("image/png");
        if (cukupKecil(data)) break;
      }
    }
    if (!cukupKecil(data)) throw new Error(`Ikon terlalu rinci. Pilih gambar sederhana (maksimal ${maksByte / 1000} KB).`);
    return data;
  } finally {
    bitmap?.close();
    URL.revokeObjectURL(url);
  }
}
