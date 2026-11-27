// Browser speech recognition is supported in browsers such as Chrome and Edge.
// The page needs microphone permission and should be opened from localhost or HTTPS.
const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

const DOT_LENGTH = 150;
const DASH_LENGTH = 400;
const SYMBOL_GAP = 150;
const LETTER_GAP = 450;
const WORD_GAP = 1050;

const FILLER_WORDS = new Set([
  "o", "a", "os", "as", "de", "do", "da", "em", "um", "uma",
  "que", "e", "para", "com", "eu", "nao"
]);

// Morse alphabet. Accents are removed before looking up a letter.
const MORSE = {
  a: ".-",    b: "-...",  c: "-.-.",  d: "-..",   e: ".",
  f: "..-.",  g: "--.",   h: "....",  i: "..",    j: ".---",
  k: "-.-",   l: ".-..",  m: "--",    n: "-.",    o: "---",
  p: ".--.",  q: "--.-",  r: ".-.",   s: "...",   t: "-",
  u: "..-",   v: "...-",  w: ".--",   x: "-..-",  y: "-.--",
  z: "--.."
};

let recognition;
let listenButton;
let arduinoButton;
let outputTestButton;
let listening = false;
let statusMessage = "Press the button and allow microphone access.";
let spokenSentence = "";
let extractedWords = [];
let arduinoPort = null;
let arduinoStatus = "Not connected";
let outputTestOn = false;
let serialWriteQueue = Promise.resolve();

// Playback state: each entry is one flash plus the pause that follows it.
let playback = [];
let playbackIndex = 0;
let activeSignal = null;
let signalEndsAt = 0;
let nextSignalAt = 0;
let gapAfterSignal = 0;

function setup() {
  createCanvas(windowWidth, windowHeight);
  textFont("Arial");
  textAlign(LEFT, TOP);

  listenButton = createButton("Start Listening");
  listenButton.position(24, 24);
  listenButton.style("padding", "10px 16px");
  listenButton.style("border", "0");
  listenButton.style("border-radius", "4px");
  listenButton.style("font-size", "16px");
  listenButton.style("cursor", "pointer");
  listenButton.mousePressed(toggleListening);

  arduinoButton = createButton("Connect Arduino");
  arduinoButton.position(190, 24);
  arduinoButton.style("padding", "10px 16px");
  arduinoButton.style("border", "0");
  arduinoButton.style("border-radius", "4px");
  arduinoButton.style("font-size", "16px");
  arduinoButton.style("cursor", "pointer");
  arduinoButton.mousePressed(toggleArduinoConnection);

  outputTestButton = createButton("Test LED + Speaker");
  outputTestButton.position(370, 24);
  outputTestButton.style("padding", "10px 16px");
  outputTestButton.style("border", "0");
  outputTestButton.style("border-radius", "4px");
  outputTestButton.style("font-size", "16px");
  outputTestButton.style("cursor", "pointer");
  outputTestButton.attribute("disabled", "");
  outputTestButton.mousePressed(toggleOutputTest);

  if (!SpeechRecognition) {
    statusMessage =
      "Speech recognition is not available in this browser. Try Chrome or Edge.";
    listenButton.attribute("disabled", "");
    listenButton.style("cursor", "not-allowed");
    return;
  }

  recognition = new SpeechRecognition();
  recognition.lang = "pt-PT";
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  // Process only final results so partial guesses do not repeatedly restart playback.
  recognition.onresult = (event) => {
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      if (event.results[i].isFinal) {
        const sentence = event.results[i][0].transcript.trim();
        if (sentence) {
          processSentence(sentence);
        }
      }
    }
  };

  recognition.onerror = (event) => {
    console.error("Speech recognition error:", event.error);

    if (event.error === "no-speech") {
      statusMessage = "I didn't hear speech yet. Keep speaking; still listening...";
      return;
    }

    // Network errors come from the browser's speech service, not the sketch.
    // Stop here instead of restarting repeatedly; the user can retry after fixing it.
    if (event.error === "network") {
      statusMessage =
        "Speech service network error. Check your internet connection, then click Start Listening to retry.";
    } else if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      statusMessage =
        "Microphone access was blocked. Allow microphone access for this page, then click Start Listening.";
    } else if (event.error === "audio-capture") {
      statusMessage =
        "No microphone was found. Connect or enable a microphone, then click Start Listening.";
    } else if (event.error === "language-not-supported") {
      statusMessage =
        "This browser does not support pt-PT recognition. Try an up-to-date Chrome or Edge.";
    } else {
      statusMessage = `Speech recognition stopped: ${event.error}. Click Start Listening to retry.`;
    }

    listening = false;
    listenButton.html("Start Listening");
  };

  // Some browsers end a continuous session after a while. Restart it while requested.
  recognition.onend = () => {
    if (listening) {
      statusMessage = "Reconnecting to speech recognition...";
      window.setTimeout(() => {
        if (listening) {
          startRecognitionSession();
        }
      }, 500);
    }
  };
}

function toggleListening() {
  if (!recognition) {
    return;
  }

  if (listening) {
    // stop() ends microphone capture and lets the browser deliver any final words.
    listening = false;
    listenButton.html("Start Listening");
    statusMessage = "Listening stopped.";
    try {
      recognition.stop();
    } catch (error) {
      // The recognition session may already have ended while its restart was pending.
      if (error.name !== "InvalidStateError") {
        statusMessage = `Could not stop speech recognition: ${error.message}`;
        console.error("Could not stop speech recognition:", error);
      }
    }
    return;
  }

  listening = true;
  listenButton.html("Stop Listening");
  statusMessage = "Starting microphone...";
  startRecognitionSession();
}

function startRecognitionSession() {
  try {
    recognition.start();
    statusMessage = "Listening in European Portuguese (pt-PT)...";
  } catch (error) {
    // An already-running session can briefly overlap with the browser's onend event.
    if (error.name !== "InvalidStateError") {
      listening = false;
      listenButton.html("Start Listening");
      statusMessage = `Could not start speech recognition: ${error.message}`;
      console.error("Could not start speech recognition:", error);
    }
  }
}

async function toggleArduinoConnection() {
  arduinoButton.attribute("disabled", "");

  try {
    if (arduinoPort) {
      sendSerialCommand("T0\n");
      outputTestOn = false;
      await serialWriteQueue;
      await arduinoPort.close();
      arduinoPort = null;
      arduinoStatus = "Not connected";
      outputTestButton.attribute("disabled", "");
      outputTestButton.html("Test LED + Speaker");
      arduinoButton.html("Connect Arduino");
      return;
    }

    if (!("serial" in navigator)) {
      arduinoStatus = "Web Serial unavailable; use Chrome or Edge on localhost/HTTPS.";
      return;
    }

    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 9600 });
    await new Promise((resolve) => window.setTimeout(resolve, 2000));
    arduinoPort = port;
    arduinoStatus = "Connected";
    outputTestOn = false;
    outputTestButton.removeAttribute("disabled");
    arduinoButton.html("Disconnect Arduino");
  } catch (error) {
    arduinoStatus = `Arduino connection failed: ${error.message}`;
    console.error("Arduino connection failed:", error);
  } finally {
    arduinoButton.removeAttribute("disabled");
  }
}

function toggleOutputTest() {
  if (!arduinoPort) {
    return;
  }

  outputTestOn = !outputTestOn;
  outputTestButton.html(outputTestOn ? "Turn Outputs Off" : "Test LED + Speaker");
  sendSerialCommand(`T${outputTestOn ? 1 : 0}\n`);
}

function sendMorseSignal(signal) {
  sendSerialCommand(`${signal.symbol}${signal.gap}\n`);
}

function sendSerialCommand(command) {
  if (!arduinoPort) {
    return;
  }

  const port = arduinoPort;
  serialWriteQueue = serialWriteQueue
    .then(async () => {
      if (!port.writable) {
        throw new Error("The serial port is not writable.");
      }
      const writer = port.writable.getWriter();
      try {
        await writer.write(new TextEncoder().encode(command));
      } finally {
        writer.releaseLock();
      }
    })
    .catch((error) => {
      arduinoStatus = `Arduino write failed: ${error.message}`;
      console.error("Arduino write failed:", error);
    });
}

function processSentence(sentence) {
  spokenSentence = sentence;
  extractedWords = getLongestWords(sentence);
  playback = makePlayback(extractedWords);
  playbackIndex = 0;
  activeSignal = null;
  nextSignalAt = millis();

  if (extractedWords.length === 0) {
    statusMessage = "No meaningful words found in that sentence.";
  } else {
    statusMessage = `Found ${extractedWords.length} word(s). Playing Morse code...`;
  }
}

function getLongestWords(sentence) {
  // Unicode letters keep the original accents for display; normalized words are
  // used for filtering, sorting, and Morse lookup.
  const words = sentence.match(/\p{L}+/gu) || [];
  return words
    .map((display, order) => ({
      display,
      normalized: removeAccents(display).toLowerCase(),
      order
    }))
    .filter((word) => !FILLER_WORDS.has(word.normalized))
    .sort((left, right) => {
      return right.normalized.length - left.normalized.length || left.order - right.order;
    })
    .slice(0, 2);
}

function removeAccents(word) {
  return word.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function makePlayback(words) {
  const letters = [];
  words.forEach((word, wordIndex) => {
    const characters = word.normalized.split("");
    characters.forEach((character, characterIndex) => {
      const code = MORSE[character];
      if (code) {
        letters.push({
          code,
          isLastLetter: characterIndex === characters.length - 1,
          isLastWord: wordIndex === words.length - 1
        });
      }
    });
  });

  const signals = [];
  letters.forEach((letter) => {
    Array.from(letter.code).forEach((symbol, symbolIndex) => {
      const isLastSignal = symbolIndex === letter.code.length - 1;
      let gap = SYMBOL_GAP;

      if (isLastSignal && letter.isLastLetter) {
        gap = letter.isLastWord ? 0 : WORD_GAP;
      } else if (isLastSignal) {
        gap = LETTER_GAP;
      }

      signals.push({
        symbol,
        length: symbol === "." ? DOT_LENGTH : DASH_LENGTH,
        gap
      });
    });
  });

  return signals;
}

function draw() {
  background(0);
  fill(255);
  noStroke();

  textSize(22);
  text("Portuguese Speech → Morse", 24, 82);

  fill(190);
  textSize(15);
  text(statusMessage, 24, 116, width - 48, 42);

  fill(150);
  textSize(14);
  text(`Arduino: ${arduinoStatus}`, 24, 158, width - 48, 24);

  fill(255);
  textSize(18);
  text("Recognized sentence:", 24, 190);
  fill(220);
  textSize(22);
  text(spokenSentence || "Speak a phrase after starting the microphone.", 24, 222, width - 48, 92);

  fill(255);
  textSize(18);
  text("Two longest meaningful words:", 24, 334);
  fill(255);
  textSize(28);
  const wordText = extractedWords.length
    ? extractedWords.map((word) => word.display).join("   ")
    : "—";
  text(wordText, 24, 366, width - 48, 70);

  advancePlayback();

  // The bright circle is the visible Morse signal.
  if (activeSignal) {
    noStroke();
    fill(255);
    circle(width / 2, height * 0.72, min(width, height) * 0.16);
  }

  fill(150);
  textSize(18);
  text(
    activeSignal ? `Now flashing: ${activeSignal}` : "Morse playback",
    24,
    height - 46
  );
}

function advancePlayback() {
  const now = millis();

  if (activeSignal && now >= signalEndsAt) {
    activeSignal = null;
    nextSignalAt = signalEndsAt + gapAfterSignal;
  }

  if (!activeSignal && playbackIndex < playback.length && now >= nextSignalAt) {
    const signal = playback[playbackIndex];
    playbackIndex += 1;
    activeSignal = signal.symbol;
    signalEndsAt = now + signal.length;
    gapAfterSignal = signal.gap;
    sendMorseSignal(signal);
    console.log(signal.symbol);
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  if (listenButton) {
    listenButton.position(24, 24);
  }
  if (arduinoButton) {
    arduinoButton.position(190, 24);
  }
  if (outputTestButton) {
    outputTestButton.position(370, 24);
  }
}
