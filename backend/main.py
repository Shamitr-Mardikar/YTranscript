import os
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from youtube_transcript_api import YouTubeTranscriptApi, TranscriptsDisabled, NoTranscriptFound
from dotenv import load_dotenv
import google.generativeai as genai


# Load environment variables from keys.env (one directory up)
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(PROJECT_ROOT, "keys.env")
if os.path.exists(ENV_PATH):
  load_dotenv(ENV_PATH)

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")

if not GEMINI_API_KEY:
  raise RuntimeError("GEMINI_API_KEY not found. Please set it in keys.env or the environment.")

genai.configure(api_key=GEMINI_API_KEY)
# Use the latest stable Gemini Flash model compatible with the current API.
gemini_model = genai.GenerativeModel("gemini-2.5-flash")

app = FastAPI(title="YTranscript Backend", version="1.0.0")

# Allow the Chrome extension (and other localhost clients) to call this API.
app.add_middleware(
  CORSMiddleware,
  allow_origins=["*"],  # for local development; can be tightened later
  allow_credentials=True,
  allow_methods=["*"],
  allow_headers=["*"],
)


def fetch_youtube_transcript(video_id: str, language: Optional[str] = "en") -> str:
  """
  Fetch the raw transcript text for a YouTube video.
  """
  try:
    languages = [language] if language else ["en"]
    api = YouTubeTranscriptApi()
    transcript = api.list(video_id).find_transcript(languages).fetch()
  except TranscriptsDisabled:
    raise HTTPException(status_code=400, detail="Transcripts are disabled for this video.")
  except NoTranscriptFound:
    raise HTTPException(status_code=404, detail="No transcript found for this video.")
  except Exception as exc:  # pragma: no cover - defensive
    raise HTTPException(status_code=500, detail=f"Failed to fetch transcript: {exc}")

  # Join all pieces into a single text block
  try:
    parts = [getattr(item, "text", "") for item in transcript]
  except TypeError:
    # Fallback if transcript is already a list of dicts
    parts = [item.get("text", "") for item in transcript]

  return " ".join(parts).strip()


def summarize_with_gemini(transcript: str) -> str:
  """
  Use Gemini to generate a concise summary of the transcript.
  """
  if not transcript:
    raise HTTPException(status_code=400, detail="Transcript is empty; cannot summarize.")

  prompt = (
    "You are a helpful assistant that summarizes YouTube video transcripts for note-taking.\n\n"
    "Summarize the following transcript into clear, concise bullet points. "
    "Focus on key ideas, important details, and any step-by-step processes. "
    "Strictly keep the format as normal text, no markdown or other formatting.\n\n"
    "Avoid hallucinating content that is not in the transcript.\n\n"
    "Transcript:\n"
    f"{transcript}"
  )

  try:
    response = gemini_model.generate_content(prompt)
  except Exception as exc:  # pragma: no cover - defensive
    raise HTTPException(status_code=500, detail=f"Failed to generate summary: {exc}")

  text = getattr(response, "text", None)
  if not text:
    raise HTTPException(status_code=500, detail="Gemini returned an empty response.")

  return text.strip()


@app.get("/transcript/{video_id}", response_class=PlainTextResponse)
async def get_transcript_summary(video_id: str, lang: Optional[str] = "en") -> str:
  """
  Fetch a YouTube transcript and return a Gemini-generated summary as plain text.

  The Chrome extension calls this endpoint and saves the returned text as a .txt file.
  """
  transcript = fetch_youtube_transcript(video_id, language=lang)
  summary = summarize_with_gemini(transcript)
  return summary


@app.get("/health", response_class=PlainTextResponse)
async def health() -> str:
  return "ok"

