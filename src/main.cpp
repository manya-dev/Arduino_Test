/*
 * Receives Morse signals over USB serial and plays them on an LED and piezo.
 *
 * Wiring for an Arduino UNO:
 *   - External LED anode (+) -> pin 3 through a 220 ohm resistor
 *   - External LED cathode (-) -> GND
 *   - Piezo speaker (+) -> pin 4
 *   - Piezo speaker (-) -> GND
 *
 * Do not connect a low-impedance speaker directly to a pin; use an appropriate
 * amplifier/driver.
 *
 * The browser sends one line per Morse signal (for example ".150") or T1/T0
 * to turn the test output on/off.
 */
#include <Arduino.h>

const uint8_t ledPin = 3;
const uint8_t buzzerPin = 4;
const unsigned int dotLength = 150;
const unsigned int dashLength = 400;

char commandBuffer[8];
uint8_t commandLength = 0;
bool commandOverflow = false;
bool outputTestOn = false;

void playSignal(char symbol, unsigned int gap)
{
  if (outputTestOn)
  {
    return;
  }

  const unsigned int signalLength = symbol == '.' ? dotLength : dashLength;

  digitalWrite(ledPin, HIGH);
  tone(buzzerPin, 800);
  delay(signalLength);
  noTone(buzzerPin);
  digitalWrite(ledPin, LOW);
  delay(gap);
}

void processCommand()
{
  if (commandOverflow || commandLength == 0)
  {
    Serial.println("ERR");
    return;
  }

  if (commandLength == 2 && commandBuffer[0] == 'T' &&
      (commandBuffer[1] == '0' || commandBuffer[1] == '1'))
  {
    outputTestOn = commandBuffer[1] == '1';
    digitalWrite(ledPin, outputTestOn ? HIGH : LOW);
    if (outputTestOn)
    {
      tone(buzzerPin, 800);
    }
    else
    {
      noTone(buzzerPin);
    }
    return;
  }

  if (commandLength < 2)
  {
    Serial.println("ERR");
    return;
  }

  const char symbol = commandBuffer[0];
  if (symbol != '.' && symbol != '-')
  {
    Serial.println("ERR");
    return;
  }

  unsigned int gap = 0;
  for (uint8_t i = 1; i < commandLength; i++)
  {
    const char digit = commandBuffer[i];
    if (digit < '0' || digit > '9')
    {
      Serial.println("ERR");
      return;
    }

    const unsigned int digitValue = digit - '0';
    if (gap > (2000 - digitValue) / 10)
    {
      Serial.println("ERR");
      return;
    }
    gap = gap * 10 + digitValue;
  }

  playSignal(symbol, gap);
}

void testOutputs()
{
  digitalWrite(ledPin, HIGH);
  delay(300);
  digitalWrite(ledPin, LOW);
  delay(200);

  tone(buzzerPin, 800);
  delay(400);
  noTone(buzzerPin);
}

void setup()
{
  pinMode(ledPin, OUTPUT);
  pinMode(buzzerPin, OUTPUT);
  digitalWrite(ledPin, LOW);
  Serial.begin(9600);
  testOutputs();
}

void loop()
{
  while (Serial.available() > 0)
  {
    const char incoming = Serial.read();

    if (incoming == '\n')
    {
      processCommand();
      commandLength = 0;
      commandOverflow = false;
    }
    else if (incoming != '\r')
    {
      if (commandLength < sizeof(commandBuffer))
      {
        commandBuffer[commandLength++] = incoming;
      }
      else
      {
        commandOverflow = true;
      }
    }
  }
}
