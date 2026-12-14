SHELL := /bin/bash
MODEL_DIR := $(HOME)/.cache/whisper
TURBO := $(MODEL_DIR)/ggml-large-v3-turbo.bin

.PHONY: help setup build start start-max doctor test selftest-asr selftest-copilot selftest-insights model clean

help:
	@echo "make setup            installs deps and compiles macOS Swift helpers"
	@echo "make build            compiles capture, OCR/PDF extractor, and call-probe helpers"
	@echo "make start            starts Deixa locally on http://127.0.0.1:5273"
	@echo "make doctor           checks local prerequisites (never captures audio)"
	@echo "make test             runs the unit and integration test suite"
	@echo "make selftest-asr     tests VAD + whisper-server on a sample WAV"
	@echo "make selftest-copilot tests knowledge base retrieval + AI streaming"
	@echo "make selftest-insights tests Radar insights + topic cards"
	@echo "make model            downloads Whisper Large v3 Turbo (~1.6 GB)"

setup: build
	npm ci --ignore-scripts

build:
	@mkdir -p bin
	swiftc -target arm64-apple-macos15.0 -O -parse-as-library -o bin/meetly-capture capture/MeetlyCapture.swift
	swiftc -target arm64-apple-macos15.0 -O -o bin/meetly-extract macos/ExtractTool.swift
	swiftc -target arm64-apple-macos15.0 -O -o bin/meetly-call-probe macos/CallProbe.swift
	# Stable ad-hoc identifier preserves macOS TCC permissions across rebuilds.
	codesign -s - -i com.deixa.capture bin/meetly-capture
	codesign -s - -i com.deixa.extract bin/meetly-extract
	codesign -s - -i com.deixa.call-probe bin/meetly-call-probe

start:
	node src/server.js

start-max:
	MEETLY_EFFORT=high MEETLY_THINKING=on \
		MEETLY_MAX_TOKENS=4000 MEETLY_KB_SNIPPETS=10 MEETLY_TRANSCRIPT_WINDOW=60 \
		MEETLY_INSIGHT_MAX_TOKENS=2000 MEETLY_INSIGHT_KB_SNIPPETS=8 \
		node src/server.js

doctor:
	node scripts/doctor.js

test:
	npm test

selftest-asr:
	node scripts/selftest-asr.js

selftest-copilot:
	node scripts/selftest-copilot.js

selftest-insights:
	node scripts/selftest-insights.js

model:
	@mkdir -p $(MODEL_DIR)
	@if [ -f "$(TURBO)" ]; then node scripts/verify-model.js "$(TURBO)"; else \
		curl -L --fail --progress-bar -o "$(TURBO).part" \
			https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo.bin && \
		node scripts/verify-model.js "$(TURBO).part" && mv "$(TURBO).part" "$(TURBO)"; \
	fi

clean:
	rm -rf bin node_modules
