VERSION 1.0 CLASS
BEGIN
  MultiUse = -1  'True
END
Attribute VB_Name = "ThisWorkbook"
Attribute VB_GlobalNameSpace = False
Attribute VB_Creatable = False
Attribute VB_PredeclaredId = True
Attribute VB_Exposed = True
Option Explicit

Private Sub Workbook_SheetChange(ByVal Sh As Object, ByVal Target As Range)
    Dim daftar As ListObject, kode As Range, kategori As Range
    Dim berubah As Range, sel As Range, referensi As Worksheet
    Dim kodeBaris As Range, kategoriBaris As Range, nilai As String
    Dim perKode As Range, perNama As Range, barisAkhir As Long

    If Sh.Name <> "Data Import" Then Exit Sub
    On Error GoTo Selesai
    Set daftar = Sh.ListObjects("DataAset")
    Set kode = daftar.ListColumns("asset_code").Range
    Set kategori = daftar.ListColumns("category").Range
    barisAkhir = Sh.UsedRange.Row + Sh.UsedRange.Rows.Count - 1
    If barisAkhir <= daftar.HeaderRowRange.Row Then Exit Sub
    Set kode = Sh.Range(Sh.Cells(daftar.HeaderRowRange.Row + 1, kode.Column), Sh.Cells(barisAkhir, kode.Column))
    Set kategori = Sh.Range(Sh.Cells(daftar.HeaderRowRange.Row + 1, kategori.Column), Sh.Cells(barisAkhir, kategori.Column))
    Set berubah = Application.Intersect(Target, Application.Union(kode, kategori))
    If berubah Is Nothing Then Exit Sub

    Set referensi = Me.Worksheets("_lists")
    Set perKode = referensi.Range("C1:C" & referensi.Cells(referensi.Rows.Count, "C").End(xlUp).Row)
    Set perNama = referensi.Range("A1:A" & referensi.Cells(referensi.Rows.Count, "A").End(xlUp).Row)
    Application.EnableEvents = False
    ' Read uncoupled cells before writing anything. In a pasted row with both
    ' fields present, the code takes precedence.
    For Each sel In berubah.Cells
        Set kodeBaris = Sh.Cells(sel.Row, kode.Column)
        Set kategoriBaris = Sh.Cells(sel.Row, kategori.Column)
        If sel.Column = kode.Column Then
            nilai = Teks(kodeBaris.Value2)
            If Len(nilai) > 0 Or Application.Intersect(Target, kategoriBaris) Is Nothing Then
                TulisTeks kategoriBaris, Cari(nilai, perKode)
            End If
        ElseIf Application.Intersect(Target, kodeBaris) Is Nothing Or Len(Teks(kodeBaris.Value2)) = 0 Then
            TulisTeks kodeBaris, Cari(Teks(kategoriBaris.Value2), perNama)
        End If
    Next sel
Selesai:
    Application.EnableEvents = True
End Sub

Private Function Teks(ByVal nilai As Variant) As String
    If Not IsError(nilai) Then Teks = Trim$(CStr(nilai))
End Function

Private Function Cari(ByVal nilai As String, ByVal daftar As Range) As String
    Dim posisi As Variant
    If Len(nilai) = 0 Then Exit Function
    nilai = Replace(Replace(Replace(nilai, "~", "~~"), "*", "~*"), "?", "~?")
    posisi = Application.Match(nilai, daftar, 0)
    If Not IsError(posisi) Then Cari = Teks(daftar.Cells(CLng(posisi), 1).Offset(0, 1).Value2)
End Function

Private Sub TulisTeks(ByVal sel As Range, ByVal nilai As String)
    sel.NumberFormat = "@"
    sel.Value2 = nilai
End Sub
