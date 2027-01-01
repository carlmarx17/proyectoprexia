"""Genera los PDF de los manuales a partir de sus páginas web (npm run manuales).

Necesita Google Chrome y PyMuPDF (pip install pymupdf). Imprime dos veces: la primera
para saber en qué página cae cada sección y la segunda con esos números en el índice.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import fitz

RAIZ = Path(__file__).resolve().parent.parent
CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
MANUALES = {
    "manual-usuario.html": "Manual-de-usuario-PREXIA.pdf",
    "manual-admin.html": "Manual-de-administrador-PREXIA.pdf",
}


def imprimir(html: Path, pdf: Path) -> None:
    pdf.unlink(missing_ok=True)
    perfil = tempfile.mkdtemp()
    orden = [CHROME, "--headless", f"--user-data-dir={perfil}", "--no-first-run", "--allow-file-access-from-files",
             "--no-pdf-header-footer", "--generate-pdf-document-outline", "--virtual-time-budget=8000",
             f"--print-to-pdf={pdf}", html.as_uri()]
    try:
        subprocess.run(orden, capture_output=True, timeout=40)
    except subprocess.TimeoutExpired:
        pass  # A veces Chrome no se cierra aunque ya haya escrito el archivo.
    shutil.rmtree(perfil, ignore_errors=True)
    if not pdf.exists():
        sys.exit(f"Chrome no generó {pdf.name}")


def paginas_indice(pdf: Path) -> list[int]:
    with fitz.open(pdf) as doc:
        enlaces = [e for e in doc[1].get_links() if e.get("page", -1) >= 0]
        return [e["page"] + 1 for e in sorted(enlaces, key=lambda e: e["from"].y0)]


def numerar(html: Path, paginas: list[int]) -> bool:
    texto = html.read_text()
    inicio, fin = texto.index('<nav class="manual-indice"'), texto.index("</nav>", texto.index('<nav class="manual-indice"'))
    indice = texto[inicio:fin]
    entradas = indice.count("<a ")
    if entradas > len(paginas):
        sys.exit(f"{html.name}: el índice tiene {entradas} entradas y el PDF {len(paginas)}")
    numeros = iter(paginas)  # Debajo del índice puede haber más enlaces; esos sobran.
    nuevo = re.sub(r'<a href="(#[^"]+)"(?: data-pag="\d+")?>', lambda m: f'<a href="{m[1]}" data-pag="{next(numeros)}">', indice)
    html.write_text(texto[:inicio] + nuevo + texto[fin:])
    return nuevo != indice


def generar(nombre: str) -> str:
    html, pdf = RAIZ / "site/pages" / nombre, RAIZ / "manuales" / MANUALES[nombre]
    imprimir(html, pdf)
    if numerar(html, paginas_indice(pdf)):
        imprimir(html, pdf)
    with fitz.open(pdf) as doc:
        return f"{pdf.relative_to(RAIZ)}: {len(doc)} páginas, {pdf.stat().st_size // 1024} KB"


if __name__ == "__main__":
    (RAIZ / "manuales").mkdir(exist_ok=True)
    with ThreadPoolExecutor() as hilos:
        for linea in hilos.map(generar, MANUALES):
            print(linea)
