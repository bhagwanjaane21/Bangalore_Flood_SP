#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <algorithm>
#include <cmath>
#include <ctime>

#include "stream_config.h"

namespace {
constexpr uint32_t REPORT_INTERVAL_MS = 30000;
constexpr uint32_t WIFI_RETRY_MS = 10000;
constexpr uint32_t ECHO_TIMEOUT_US = 30000;
constexpr int SAMPLE_COUNT = 5;
uint32_t lastReport;
uint32_t lastReconnect;

float measureWaterDepth() {
    float ranges[SAMPLE_COUNT];
    int valid = 0;
    for (int sample = 0; sample < SAMPLE_COUNT; ++sample) {
        digitalWrite(TRIGGER_PIN, LOW);
        delayMicroseconds(3);
        digitalWrite(TRIGGER_PIN, HIGH);
        delayMicroseconds(10);
        digitalWrite(TRIGGER_PIN, LOW);
        const unsigned long echo = pulseIn(ECHO_PIN, HIGH, ECHO_TIMEOUT_US);
        const float distance = echo * 0.0001715f;
        if (distance >= 0.03f && distance <= 4.0f) ranges[valid++] = distance;
        delay(65);
    }
    if (valid < 3) return NAN;
    std::sort(ranges, ranges + valid);
    const float middle = (ranges[(valid - 1) / 2] + ranges[valid / 2]) * 0.5f;
    return std::max(0.0f, SENSOR_HEIGHT_M - middle);
}

void publishReading(float depth) {
    if (!std::isfinite(depth)) {
        Serial.println("No valid depth sample");
        return;
    }

    char payload[160];
    char timestamp[25];
    std::time_t observed = std::time(nullptr);
    std::tm utc;
    if (observed >= 1700000000 && gmtime_r(&observed, &utc) &&
        std::strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%SZ", &utc)) {
        snprintf(payload, sizeof(payload),
                 "{\"node_id\":\"%s\",\"water_depth_m\":%.3f,\"observed_at\":\"%s\"}",
                 STATION_ID, depth, timestamp);
    } else {
        snprintf(payload, sizeof(payload), "{\"node_id\":\"%s\",\"water_depth_m\":%.3f}", STATION_ID, depth);
    }

    WiFiClient client;
    HTTPClient http;
    http.setConnectTimeout(2500);
    http.setTimeout(2500);
    if (!http.begin(client, STREAM_URL)) {
        Serial.println("Could not start the bench HTTP request");
        return;
    }
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Device-Token", STREAM_TOKEN);
    const int status = http.POST(String(payload));
    Serial.printf("%s %.3f m · HTTP %d\n", STATION_ID, depth, status);
    http.end();
}
}

void setup() {
    Serial.begin(115200);
    pinMode(TRIGGER_PIN, OUTPUT);
    pinMode(ECHO_PIN, INPUT);
    digitalWrite(TRIGGER_PIN, LOW);
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    configTime(0, 0, "pool.ntp.org");
    lastReport = millis() - REPORT_INTERVAL_MS;
    lastReconnect = millis();
}

void loop() {
    const uint32_t now = millis();
    if (WiFi.status() != WL_CONNECTED) {
        if (now - lastReconnect >= WIFI_RETRY_MS) {
            lastReconnect = now;
            WiFi.reconnect();
        }
    } else if (now - lastReport >= REPORT_INTERVAL_MS) {
        lastReport = now;
        publishReading(measureWaterDepth());
    }
    delay(20);
}
