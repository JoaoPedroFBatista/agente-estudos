import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

const MODEL = "gemini-3.5-flash-lite";
const API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const HISTORICO_PATH = path.resolve("historico.json");
const MAX_ITENS_NO_PROMPT = 30;

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    materiais: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          tipo: { type: "STRING" },
          titulo: { type: "STRING" },
          url: { type: "STRING" },
          resumo: { type: "STRING" },
        },
        required: ["tipo", "titulo", "url", "resumo"],
      },
    },
    sprint: {
      type: "OBJECT",
      properties: {
        objetivo: { type: "STRING" },
        passos: {
          type: "ARRAY",
          items: { type: "STRING" },
        },
      },
      required: ["objetivo", "passos"],
    },
  },
  required: ["materiais", "sprint"],
};

function obterConfiguracao() {
  const tema = process.argv.slice(2).join(" ").trim();
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!tema) {
    throw new Error('Uso correto: node --env-file=.env estudos.js "tema de estudo"');
  }

  if (!apiKey) {
    throw new Error("GEMINI_API_KEY não encontrada no arquivo .env");
  }

  return { tema, apiKey };
}

async function carregarHistorico() {
  try {
    const bruto = await fs.readFile(HISTORICO_PATH, "utf-8");
    const parsed = JSON.parse(bruto);

    return {
      sessoes: Array.isArray(parsed.sessoes) ? parsed.sessoes : [],
      urlsVistas: Array.isArray(parsed.urlsVistas) ? parsed.urlsVistas : [],
    };
  } catch (erro) {
    if (erro.code === "ENOENT") {
      return { sessoes: [], urlsVistas: [] };
    }
    throw new Error(`Falha ao ler historico.json: ${erro.message}`);
  }
}

function filtrarMateriaisRepetidos(materiais, urlsVistas) {
  const vistos = new Set(urlsVistas.map((u) => u.trim()));
  const novos = [];
  const repetidos = [];

  for (const item of materiais) {
    const urlLimpa = item.url?.trim();
    if (!urlLimpa) continue;

    if (vistos.has(urlLimpa)) {
      repetidos.push(item);
    } else {
      vistos.add(urlLimpa);
      novos.push(item);
    }
  }

  return { novos, repetidos };
}

async function salvarHistorico(historicoAtual, tema, resultado, materiaisNovos) {
  const lista = materiaisNovos ?? resultado.materiais;
  const urlsNovas = lista.map((item) => item.url?.trim()).filter(Boolean);
  const urlsUnicas = [...new Set([...historicoAtual.urlsVistas, ...urlsNovas])];

  const novaSessao = {
    data: new Date().toISOString(),
    tema,
    objetivoSprint: resultado.sprint.objetivo,
    materiais: lista.map(({ tipo, titulo, url }) => ({
      tipo,
      titulo,
      url,
    })),
  };

  const payload = {
    sessoes: [...historicoAtual.sessoes, novaSessao],
    urlsVistas: urlsUnicas,
  };

  await fs.writeFile(HISTORICO_PATH, JSON.stringify(payload, null, 2), "utf-8");
}

function montarPrompt(assunto, historico) {
  const ultimasSessoes = historico.sessoes
    .slice(-5)
    .map((s) => `- ${s.tema} (sprint: ${s.objetivoSprint})`)
    .join("\n");

  const urlsEvitar = historico.urlsVistas
    .slice(-MAX_ITENS_NO_PROMPT)
    .map((u) => `- ${u}`)
    .join("\n");

  const blocoMemoria =
    historico.sessoes.length === 0
      ? "Nenhuma sessão anterior registrada."
      : `Sessões anteriores recentes:\n${ultimasSessoes}\n\nURLs já recomendadas (NÃO repita nenhuma delas):\n${urlsEvitar || "- nenhuma"}`;

  return `
Atue como um mentor de programação focado em prática.
Contexto de memória local do aluno:
${blocoMemoria}

Para o tema "${assunto}", avance na trilha sem repetir conteúdos já vistos e entregue:
- 2 documentações ou artigos oficiais (tipo: "Docs")
- 1 vídeo curto/direto ou curso gratuito (tipo: "Vídeo")
- 1 mini-sprint prático de 30 minutos com objetivo e passos curtos (1 linha por passo, sem blocos longos de código).
Use apenas URLs completas começando com https://.
`.trim();
}

async function buscarMateriais(assunto, apiKey, historico) {
  const url = `${API_BASE_URL}/${MODEL}:generateContent?key=${apiKey}`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      contents: [{ parts: [{ text: montarPrompt(assunto, historico) }] }],
      generationConfig: {
        maxOutputTokens: 4096,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
      },
    }),
  });

  if (!response.ok) {
    const erroTexto = await response.text();
    throw new Error(`Erro HTTP ${response.status}: ${erroTexto}`);
  }

  const dados = await response.json();
  const candidato = dados?.candidates?.[0];

  const texto = candidato?.content?.parts
    ?.map((parte) => parte.text ?? "")
    .join("")
    .trim();

  if (!texto) {
    throw new Error("A API respondeu sem conteúdo válido.");
  }

  return JSON.parse(texto);
}

function abrirNoNavegador(url) {
  if (!url.startsWith("https://") && !url.startsWith("http://")) {
    throw new Error(`URL inválida bloqueada por segurança: ${url}`);
  }

  execFile("cmd.exe", ["/c", "start", "", url], (erro) => {
    if (erro) {
      console.error("Não foi possível abrir o navegador:", erro.message);
    }
  });
}

function exibirResultado(resultado, totalSessoes) {
  console.log(`=== MATERIAIS RECOMENDADOS (Memória: ${totalSessoes} sessões) ===`);
  resultado.materiais.forEach((item, index) => {
    console.log(`\n[${index + 1}] (${item.tipo}) ${item.titulo}`);
    console.log(`    Resumo: ${item.resumo}`);
    console.log(`    Link:   ${item.url}`);
  });

  console.log("\n=== MINI-SPRINT PRÁTICO (30 MIN) ===");
  console.log(`Objetivo: ${resultado.sprint.objetivo}`);
  resultado.sprint.passos.forEach((passo, index) => {
    console.log(`  ${index + 1}. ${passo}`);
  });
  console.log("");
}

async function perguntarEAbrir(materiais) {
  const rl = readline.createInterface({ input, output });

  try {
    const resposta = await rl.question(
      `Digite o número do link para abrir (1-${materiais.length}) ou Enter para sair: `
    );

    const numero = Number(resposta.trim());

    if (!resposta.trim()) {
      console.log("Saindo sem abrir links.");
      return;
    }

    if (Number.isInteger(numero) && numero >= 1 && numero <= materiais.length) {
      const escolhido = materiais[numero - 1];
      console.log(`Abrindo: ${escolhido.titulo}...`);
      abrirNoNavegador(escolhido.url);
    } else {
      console.log("Opção inválida. Nenhum link foi aberto.");
    }
  } finally {
    rl.close();
  }
}

async function main() {
  try {
    const { tema, apiKey } = obterConfiguracao();
    const historico = await carregarHistorico();

    console.log(
      `\nBuscando materiais sobre: "${tema}" (histórico: ${historico.urlsVistas.length} URLs)...\n`
    );

    const resultado = await buscarMateriais(tema, apiKey, historico);
    const { novos, repetidos } = filtrarMateriaisRepetidos(
      resultado.materiais,
      historico.urlsVistas
    );

    if (repetidos.length > 0) {
      console.warn(
        `⚠️ ${repetidos.length} link(s) já estavam no histórico e foram filtrados.`
      );
    }

    const materiaisParaSalvar = novos.length > 0 ? novos : resultado.materiais;
    const resultadoExibir = {
      ...resultado,
      materiais: materiaisParaSalvar,
    };

    await salvarHistorico(historico, tema, resultadoExibir, materiaisParaSalvar);
    exibirResultado(resultadoExibir, historico.sessoes.length + 1);
    await perguntarEAbrir(resultadoExibir.materiais);
  } catch (erro) {
    console.error("Falha:", erro.message);
    process.exitCode = 1;
  }
}

main();
