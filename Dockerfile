FROM node:22-slim
WORKDIR /app
# OCR local (images + PDF scannés) : Tesseract (français + anglais) et poppler-utils (pdftoppm)
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-fra tesseract-ocr-eng poppler-utils \
 && rm -rf /var/lib/apt/lists/*
COPY package.json ./
RUN npm install --omit=dev
COPY . .
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node", "index.js"]
