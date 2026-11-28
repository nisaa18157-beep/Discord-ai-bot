#!/data/data/com.termux/files/usr/bin/bash
set -e

echo "=== SquadLounge Android Termux Setup ==="
pkg update -y
pkg install -y nodejs-lts ffmpeg git

if [ ! -f ".env" ]; then
  cp .env.example .env
  echo ""
  echo "Created .env from .env.example."
  echo "IMPORTANT: Edit .env and put your real GEMINI_API_KEY inside before starting!"
fi

npm install
echo ""
echo "Setup complete! Start SquadLounge anytime with:"
echo "  npm run dev"
echo "Then open http://localhost:3000 in your Android tablet browser."
