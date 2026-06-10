const readline = require("readline");
const fs = require("fs");
const { loadConfig, saveConfig, loadSecret, saveSecret, clearAll, runtimeState } = require("./store");
const { stateDir } = require("./paths");
const path = require("path");

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (next && !next.startsWith("--")) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = true;
      }
      continue;
    }
    args._.push(arg);
  }
  return args;
}

function redactRuntimeState(state) {
  return {
    ...state,
    apiKey: state.apiKey ? "<saved>" : null,
  };
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    rl.question(question, (answer) => {
      rl.history = rl.history.slice(1);
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });

    rl._writeToOutput = function writeToOutput(text) {
      if (text.includes(question)) {
        rl.output.write(text);
      } else {
        rl.output.write("*");
      }
    };
  });
}

function readPrompt(args) {
  if (args["prompt-file"]) {
    return fs.readFileSync(path.resolve(args["prompt-file"]), "utf8").trim();
  }
  if (args.prompt) {
    return String(args.prompt).trim();
  }
  throw new Error("Missing prompt. Use --prompt or --prompt-file.");
}

function normalizeBaseUrl(baseUrl) {
  const trimmed = String(baseUrl).replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

function normalizeOutputFormat(value) {
  const fmt = (value || "png").toLowerCase();
  if (!["png", "jpeg", "jpg", "webp"].includes(fmt)) {
    throw new Error("output-format must be png, jpeg, jpg, or webp.");
  }
  return fmt === "jpg" ? "jpeg" : fmt;
}

function normalizeGenerateEndpoint(value) {
  const endpoint = String(value || "responses").toLowerCase();
  if (!["responses", "images", "auto"].includes(endpoint)) {
    throw new Error("endpoint must be responses, images, or auto.");
  }
  return endpoint;
}

function buildOutputPaths({ out, outDir, outputFormat, count }) {
  const ext = `.${outputFormat}`;
  if (outDir) {
    const base = path.resolve(outDir);
    fs.mkdirSync(base, { recursive: true });
    return Array.from({ length: count }, (_, i) => path.join(base, `image_${i + 1}${ext}`));
  }

  let output = path.resolve(out || "E:\\留存资源\\AI生图\\output.png");
  if (!path.extname(output)) {
    output = `${output}${ext}`;
  }
  if (count === 1) {
    return [output];
  }
  const parsed = path.parse(output);
  return Array.from(
    { length: count },
    (_, i) => path.join(parsed.dir, `${parsed.name}-${i + 1}${parsed.ext}`)
  );
}

async function writeImages(images, outputs, force) {
  for (const [index, item] of images.entries()) {
    const output = outputs[index];
    if (!output) return;
    if (fs.existsSync(output) && !force) {
      throw new Error(`Output already exists: ${output}. Re-run with --force to overwrite.`);
    }
    fs.mkdirSync(path.dirname(output), { recursive: true });
    if (item.b64_json) {
      fs.writeFileSync(output, Buffer.from(item.b64_json, "base64"));
      console.log(`Wrote ${output}`);
      continue;
    }
    if (item.url) {
      const response = await fetch(item.url);
      if (!response.ok) {
        throw new Error(`Image download failed: ${response.status} ${item.url}`);
      }
      const arrayBuffer = await response.arrayBuffer();
      fs.writeFileSync(output, Buffer.from(arrayBuffer));
      console.log(`Downloaded ${output}`);
      continue;
    }
    throw new Error("Unexpected image API response: each data item must include b64_json or url.");
    console.log(`Wrote ${output}`);
  }
}

function parseImageArgs(args) {
  const images = [];
  const passthrough = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const next = args[i + 1];
    if (arg === "--image" && next) {
      images.push(path.resolve(next));
      i += 1;
      continue;
    }
    passthrough.push(arg);
  }
  return { images, passthrough };
}

function buildPayload(commandName, args, images) {
  const prompt = readPrompt(args);
  const payload = {
    model: args.model || "gpt-image-2",
    prompt,
    n: Number(args.n || 1),
    size: args.size || "auto",
    quality: args.quality || "medium",
    output_format: normalizeOutputFormat(args["output-format"]),
  };

  if (args.background) payload.background = args.background;
  if (args.moderation) payload.moderation = args.moderation;
  if (args["output-compression"]) payload.output_compression = Number(args["output-compression"]);
  if (commandName === "edit" && args["input-fidelity"]) payload.input_fidelity = args["input-fidelity"];
  if (commandName === "edit" && images.length === 0) {
    throw new Error("edit requires at least one --image <path>.");
  }
  return payload;
}

async function callGenerateApi(state, payload) {
  const response = await fetch(`${normalizeBaseUrl(state.baseUrl)}/images/generations`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${state.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Image generation failed: ${response.status} ${await response.text()}`);
  }

  return response.json();
}

function responsesGeneratePayload(payload) {
  const tool = {
    type: "image_generation",
    size: payload.size,
    quality: payload.quality,
    output_format: payload.output_format,
  };

  if (payload.background) tool.background = payload.background;
  if (payload.moderation) tool.moderation = payload.moderation;
  if (payload.output_compression) tool.output_compression = payload.output_compression;

  return {
    model: payload.model,
    input: [{
      role: "user",
      content: [{ type: "input_text", text: payload.prompt }],
    }],
    tools: [tool],
    stream: true,
  };
}

function normalizeImageBase64(value) {
  if (typeof value !== "string") return null;
  const dataUrlMatch = value.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,(.+)$/i);
  const raw = (dataUrlMatch ? dataUrlMatch[1] : value).replace(/\s+/g, "");
  if (raw.length < 1000 || !/^[A-Za-z0-9+/_=-]+$/.test(raw)) return null;
  return raw.replace(/-/g, "+").replace(/_/g, "/");
}

function collectResponseImages(value, bucket = { images: [], partials: [], urls: [] }, parentKey = "") {
  if (!value) return bucket;

  if (Array.isArray(value)) {
    value.forEach((item) => collectResponseImages(item, bucket, parentKey));
    return bucket;
  }

  if (typeof value !== "object") {
    return bucket;
  }

  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string") {
      if (key === "url" && /^https?:\/\//i.test(child)) {
        bucket.urls.push(child);
        continue;
      }

      const b64 = normalizeImageBase64(child);
      if (b64) {
        if (key === "partial_image_b64") {
          bucket.partials.push(b64);
        } else if (["b64_json", "result", "image", "image_b64", "data"].includes(key)) {
          bucket.images.push(b64);
        }
      }
      continue;
    }

    collectResponseImages(child, bucket, key);
  }

  return bucket;
}

function parseSseData(text) {
  const events = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      events.push(JSON.parse(data));
    } catch {}
  }
  return events;
}

function imagesFromResponsesBody(text, contentType) {
  const bucket = { images: [], partials: [], urls: [] };

  if (contentType.includes("text/event-stream")) {
    for (const event of parseSseData(text)) {
      collectResponseImages(event, bucket);
    }
  } else {
    collectResponseImages(JSON.parse(text), bucket);
  }

  const images = bucket.images.length > 0 ? bucket.images : bucket.partials.slice(-1);
  return [
    ...images.map((b64) => ({ b64_json: b64 })),
    ...bucket.urls.map((url) => ({ url })),
  ];
}

async function callSingleGenerateResponsesApi(state, payload) {
  const response = await fetch(`${normalizeBaseUrl(state.baseUrl)}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${state.apiKey}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(responsesGeneratePayload(payload)),
  });

  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(`Responses image generation failed: ${response.status} ${bodyText}`);
  }

  const images = imagesFromResponsesBody(bodyText, response.headers.get("content-type") || "");
  if (images.length === 0) {
    throw new Error("Unexpected Responses API response: no generated image found.");
  }
  return { data: images };
}

async function callGenerateResponsesApi(state, payload) {
  const count = Math.max(1, Number(payload.n || 1));
  const data = [];
  for (let i = 0; i < count; i += 1) {
    const result = await callSingleGenerateResponsesApi(state, { ...payload, n: 1 });
    data.push(...result.data.slice(0, 1));
  }
  return { data };
}

async function callGenerateAutoApi(state, payload) {
  try {
    return await callGenerateResponsesApi(state, payload);
  } catch (error) {
    if (!/(404|405|not found|unsupported|unknown endpoint)/i.test(String(error.message))) {
      throw error;
    }
    return callGenerateApi(state, payload);
  }
}

async function callEditApi(state, payload, images, maskPath) {
  const form = new FormData();
  Object.entries(payload).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      form.append(key, String(value));
    }
  });

  for (const imagePath of images) {
    const fileBuffer = fs.readFileSync(imagePath);
    form.append("image", new Blob([fileBuffer]), path.basename(imagePath));
  }

  if (maskPath) {
    const maskBuffer = fs.readFileSync(maskPath);
    form.append("mask", new Blob([maskBuffer]), path.basename(maskPath));
  }

  const response = await fetch(`${normalizeBaseUrl(state.baseUrl)}/images/edits`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${state.apiKey}`,
    },
    body: form,
  });

  if (!response.ok) {
    throw new Error(`Image edit failed: ${response.status} ${await response.text()}`);
  }

  return response.json();
}

async function configureCommand(args) {
  if (args.clear) {
    clearAll();
    console.log("api2img configuration cleared.");
    return 0;
  }

  const config = loadConfig();
  const secret = loadSecret();

  if (args["base-url"]) {
    config.baseUrl = String(args["base-url"]).replace(/\/+$/, "");
  }

  let nextKey = null;
  if (args["api-key"]) {
    nextKey = String(args["api-key"]);
  } else if (args["update-key"]) {
    nextKey = await promptHidden("API key: ");
  }

  if (!config.baseUrl && !nextKey && !secret.apiKey) {
    throw new Error("No changes requested. Provide --base-url, --update-key, or --clear.");
  }

  saveConfig(config);
  let backendName = secret.backend || "none";
  let fallbackUsed = Boolean(secret.fallbackUsed);
  if (nextKey) {
    const saved = saveSecret({ apiKey: nextKey });
    backendName = saved.backend || backendName;
    fallbackUsed = Boolean(saved.fallbackUsed);
  }

  console.log("api2img configuration saved.");
  console.log(`configPath=${stateDir()}`);
  if (config.baseUrl) {
    console.log(`baseUrl=${config.baseUrl}`);
  }
  console.log(`apiKey=${nextKey || secret.apiKey ? "<saved>" : "<missing>"}`);
  console.log(`secretBackend=${backendName}`);
  console.log(`secretFallbackUsed=${fallbackUsed}`);
  return 0;
}

function doctorCommand() {
  const state = runtimeState();
  console.log(JSON.stringify(redactRuntimeState(state), null, 2));
  return state.configured ? 0 : 1;
}

function envCommand() {
  const state = runtimeState();
  console.log(JSON.stringify(redactRuntimeState(state), null, 2));
  return state.configured ? 0 : 1;
}

async function runImageCommand(commandName, rawArgs) {
  const state = runtimeState();
  if (!state.baseUrl || !state.apiKey) {
    throw new Error("api2img is not configured. Run `api2img configure --base-url <url> --api-key <key>` first.");
  }

  const args = parseArgs(rawArgs);
  const { images } = parseImageArgs(rawArgs);
  const payload = buildPayload(commandName, args, images);
  const endpoint = commandName === "generate" ? normalizeGenerateEndpoint(args.endpoint) : "images";
  const outputs = buildOutputPaths({
    out: args.out,
    outDir: args["out-dir"],
    outputFormat: payload.output_format,
    count: payload.n,
  });

  if (args["dry-run"]) {
    const preview = {
      endpoint: commandName === "edit"
        ? "/v1/images/edits"
        : endpoint === "images" ? "/v1/images/generations" : "/v1/responses",
      outputs,
      ...payload,
    };
    if (commandName === "generate" && endpoint !== "images") {
      preview.responsesPayload = responsesGeneratePayload(payload);
    }
    if (commandName === "edit") {
      preview.image = images;
      if (args.mask) preview.mask = path.resolve(args.mask);
    }
    console.log(JSON.stringify(preview, null, 2));
    return 0;
  }

  let result;
  if (commandName === "edit") {
    result = await callEditApi(state, payload, images, args.mask ? path.resolve(args.mask) : null);
  } else if (endpoint === "images") {
    result = await callGenerateApi(state, payload);
  } else if (endpoint === "auto") {
    result = await callGenerateAutoApi(state, payload);
  } else {
    result = await callGenerateResponsesApi(state, payload);
  }

  if (!result.data || !Array.isArray(result.data)) {
    throw new Error("Unexpected image API response: missing data array.");
  }

  await writeImages(result.data, outputs, Boolean(args.force));
  return 0;
}

async function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];

  if (!command || command === "help") {
    console.log("api2img commands: configure, doctor, env, generate, edit");
    return 0;
  }

  if (command === "configure") {
    return configureCommand(args);
  }

  if (command === "doctor") {
    return doctorCommand();
  }

  if (command === "env") {
    return envCommand();
  }

  if (command === "generate" || command === "edit") {
    return runImageCommand(command, argv.slice(1));
  }

  throw new Error(`Unknown command: ${command}`);
}

module.exports = {
  main,
};
