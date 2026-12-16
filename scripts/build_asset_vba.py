"""Build the embedded VBA project from the tracked source.

In an isolated Python environment, install ms-ovba==0.0.1 and
ms-ovba-compression==1.0.1, then run python scripts/build_asset_vba.py.
The web server only embeds the resulting file. It never runs VBA.
"""
import os
import shutil
import struct
import tempfile
import uuid
from pathlib import Path

from ms_ovba.Models.Entities.doc_module import DocModule
from ms_ovba.Models.Entities.reference import Reference
from ms_ovba.Models.Entities.reference_registered import ReferenceRegistered
from ms_ovba.Models.Fields.libid_reference import LibidReference
from ms_ovba.Views.project_ole_file import ProjectOleFile
from ms_ovba.vbaProject import VbaProject
from ms_ovba_compression.ms_ovba import MsOvba


def compress_vba(self, data):
    """MS-OVBA literal chunks, avoiding the generator's backreference encoder."""
    out = bytearray(b"\x01")
    for i in range(0, len(data), 4096):
        chunk = data[i:i+4096]
        literal = b"".join(b"\x00" + chunk[j:j+8] for j in range(0, len(chunk), 8))
        if len(literal) <= 4096:
            out += struct.pack("<H", 0xB000 | (len(literal) - 1)) + literal
        else:
            out += struct.pack("<H", 0x3FFF) + chunk.ljust(4096, b" ")
    return bytes(out)


def main():
    sumber = Path(__file__).resolve().parents[1] / "backend" / "static" / "vba"
    MsOvba.compress = compress_vba
    project = VbaProject()
    project.project_id = "{9C74C782-EEEB-469E-A97A-F29584F8E760}"
    identitas_ole = uuid.UUID("00020430-0000-0000-c000-000000000046")
    project.add_reference(Reference(ReferenceRegistered(LibidReference(
        identitas_ole, "2.0", "0", r"C:\Windows\System32\stdole2.tlb", "OLE Automation")), "stdole"))
    cwd = Path.cwd()
    with tempfile.TemporaryDirectory() as temp:
        os.chdir(temp)
        try:
            for nama, akhir in (("ThisWorkbook", "19"), ("Sheet1", "20"), ("Sheet2", "20"), ("Sheet3", "20")):
                file = Path(f"{nama}.cls")
                if nama == "ThisWorkbook":
                    shutil.copyfile(sumber / file.name, file)
                else:
                    file.write_text(
                        f'VERSION 1.0 CLASS\nBEGIN\n  MultiUse = -1\nEND\nAttribute VB_Name = "{nama}"\n'
                        'Attribute VB_GlobalNameSpace = False\nAttribute VB_Creatable = False\n'
                        'Attribute VB_PredeclaredId = True\nAttribute VB_Exposed = True\n',
                        encoding="ascii")
                modul = DocModule(nama)
                modul.add_file(str(file))
                modul.add_guid(uuid.UUID(f"000208{akhir}-0000-0000-c000-000000000046"))
                modul.normalize_file()
                if nama == "ThisWorkbook":
                    normal = file.with_suffix(".cls.new")
                    isi = normal.read_text(encoding="ascii")
                    kepala, isi = isi.split("Option Explicit", 1)
                    kode, atribut = isi.split("Attribute VB_TemplateDerived", 1)
                    normal.write_text(kepala + "Attribute VB_TemplateDerived" + atribut +
                                      "Option Explicit" + kode, encoding="ascii", newline="\r\n")
                project.add_module(modul)
            ProjectOleFile.write_file(project)
            shutil.copyfile("vbaProject.bin", sumber / "vbaProject.bin")
        finally:
            os.chdir(cwd)


if __name__ == "__main__":
    main()
