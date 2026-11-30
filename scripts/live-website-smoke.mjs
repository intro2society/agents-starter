const base = "https://theintro2society.org";

async function expectOk(path, options) {
  const response = await fetch(base + path, options);
  const body = await response.text();
  if (!response.ok) {
    throw new Error(path + " returned HTTP " + response.status + ": " + body.slice(0, 500));
  }
  return { response, body };
}

// Workers AI free allocations can be exhausted independently of application health.
// Treat only the documented 4006 quota response as a skipped live-AI check; all other
// HTTP errors remain failures so genuine regressions are not hidden.
async function requestAi(path, options) {
  const response = await fetch(base + path, options);
  const body = await response.text();
  if (!response.ok) {
    let payload = {};
    try { payload = JSON.parse(body); } catch {}
    if (String(payload.error ?? "").includes("4006")) {
      console.log("SKIP: " + path + " unavailable because the Workers AI free daily quota is exhausted (error 4006).");
      return { quotaExhausted: true, response, body };
    }
    throw new Error(path + " returned HTTP " + response.status + ": " + body.slice(0, 500));
  }
  return { quotaExhausted: false, response, body };
}

const llms = await expectOk("/llms.txt");
if (!llms.body.includes("The Intro2Society")) {
  throw new Error("llms.txt did not contain the expected site identity");
}
console.log("PASS: public site discovery file");

const models = await expectOk("/v1/models");
const modelData = JSON.parse(models.body);
if (!Array.isArray(modelData.data) || !modelData.data.length) {
  throw new Error("Model listing did not return any models");
}
console.log("PASS: model discovery endpoint");

const chatBody = JSON.stringify({
  messages: [{
    role: "user",
    content: "Use current public-web research to explain Cloudflare Browser Rendering. Give a short answer and include the source URLs you consulted."
  }]
});

let answer = "";
let chatQuotaExhausted = false;
for (let attempt = 1; attempt <= 3; attempt++) {
  const chat = await requestAi("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: chatBody
  });
  if (chat.quotaExhausted) {
    chatQuotaExhausted = true;
    break;
  }
  const chatData = JSON.parse(chat.body);
  const message = chatData.choices?.[0]?.message;
  answer = message?.content;
  if (typeof answer !== "string" || answer.length < 30) {
    throw new Error("Chat endpoint did not return a substantive assistant response");
  }
  if (/https?:\/\//i.test(answer)) break;
  console.log("CHAT_RESEARCH_DIAGNOSTIC", JSON.stringify({
    attempt,
    answerPreview: answer.slice(0, 300)
  }));
}
if (!chatQuotaExhausted && !/https?:\/\//i.test(answer)) {
  throw new Error("Chat response did not cite any source URL; current web research could not be verified from the answer");
}
if (!chatQuotaExhausted) {
  console.log("PASS: website chat returned a researched answer with source URL(s)");
}

let imageStatus = "skipped_due_to_chat_quota";
let imageContentType = "";
if (!chatQuotaExhausted) {
  const image = await requestAi("/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "flux",
      stream: false,
      messages: [{
        role: "user",
        content: "Create a clean, simple square editorial icon of a magnifying glass over a small globe, white background, crisp vector-like style."
      }]
    })
  });
  if (image.quotaExhausted) {
    imageStatus = "skipped_due_to_quota";
  } else {
    const imageData = JSON.parse(image.body);
    const imageText = imageData.choices?.[0]?.message?.content || "";
    const match = imageText.match(/!\[Image\]\((https:\/\/[^)]+)\)/);
    if (!match) {
      throw new Error("Image endpoint did not return a generated image URL");
    }
    const imageResponse = await fetch(match[1]);
    if (!imageResponse.ok || !/image\//i.test(imageResponse.headers.get("content-type") || "")) {
      throw new Error("Generated image could not be retrieved: HTTP " + imageResponse.status);
    }
    imageStatus = imageResponse.status;
    imageContentType = imageResponse.headers.get("content-type");
    console.log("PASS: image generation returned a retrievable image");
  }
}

console.log(JSON.stringify({
  chatStatus: chatQuotaExhausted ? "skipped_due_to_quota" : "passed",
  chatCharacters: answer.length,
  citedUrls: (answer.match(/https?:\/\/[^\s)]+/g) || []).slice(0, 5),
  imageStatus,
  imageContentType
}, null, 2));
