# Ketonet AI — Neuro-Symbolic 3-Way Clinical Benchmark (GLUT-1)

Prototipo sperimentale interattivo di tesi magistrale in Ingegneria Informatica — **Politecnico di Milano (DEIB)**.

L'applicazione confronta in parallelo **3 configurazioni architetturali** per la generazione in linguaggio naturale (*Zero-Click Tecnici*) di pasti per la terapia chetogenica della Sindrome da Deficit di GLUT-1, a parità di solutore deterministico **HiGHS L1-MILP (WebAssembly)** e **Layer 3 Faithfulness Verifier**:

1. **Baseline Open-Weight (Groq v5 PRO):** proxy prestazionale del deployment On-Premise su GPU locale (RTX 4090) per la conformità GDPR Art. 9 e MDR 2017/745.
2. **Frontier Ver. A (GLUT-1 su Catalogo BDA):** ragionamento clinico frontier ancorato al database nutrizionale certificato BDA + calcolo originalità Jaccard.
3. **Frontier Ver. B (Open-Domain + Audit GIGO):** scelta libera degli ingredienti e stima parametrica dei macro/100g verificata a valle contro BDA per misurare empiricamente il rischio GIGO (*Garbage In, Garbage Out*).

## Modello BYOK (*Bring Your Own Key*) — Zero Server
* L'applicazione è **100% statica** e gira interamente nel browser su GitHub Pages.
* Ogni tester inserisce la propria chiave API (**OpenAI**, **Anthropic** o **Groq**) nel pannello **🔑 API Keys**.
* Le chiavi vengono salvate **esclusivamente nel browser locale dell'utente** (`localStorage` o `sessionStorage`) e non transitano mai da server terzi né dal repository GitHub.
* Al termine delle prove è possibile scaricare tutti i risultati, le telemetrie e i voti in formato **`.jsonl`** o **`.csv`**.

## Dataset Clinico Integrato (2.644 Alimenti BDA · 4.373 Ricette · 18 Profili)
Sono disponibili due modalità senza modificare il codice:
1. **Nel repository:** sostituire i file nella cartella `data/` mantenendo esattamente i nomi:
   * `data/master_catalogo_alimenti.json`
   * `data/master_ricettario_e_pasti.json`
   * `data/master_setup_profili.json`
2. **Solo in locale (senza pubblicare dati privati su GitHub):** cliccare **📂 Dataset** nella barra in alto e selezionare i file JSON dal proprio PC (vengono caricati solo nella RAM del browser).
