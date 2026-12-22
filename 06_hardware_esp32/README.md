# STREAM ESP32 bench node

This PlatformIO project targets an ESP32 DevKit with an ultrasonic module that exposes trigger and echo pins. The sketch takes five echo measurements, uses a median of the valid distances, and subtracts that distance from the calibrated zero-depth reference. It posts a reading every 30 seconds while connected.

1. Copy `src/stream_config.example.h` to `src/stream_config.h`. Set the bench Wi-Fi, station ID, local ingestion URL, and device token. Keep the configured file private.
2. Set a measured `SENSOR_HEIGHT_M` in metres. The defaults assign trigger to GPIO 26 and echo to GPIO 25. Use the voltage level specified by the module and protect the ESP32 GPIO with level shifting if the echo line uses a higher voltage than the ESP32 GPIO rating. Share the signal ground.
3. On the laptop, set `STREAM_DEVICE_TOKEN` to the token entered in the sketch and run `python 02_backend/stream_control.py --host IP_ADDRESS --port 8765` from the project root. Substitute the laptop's private bench-network IP for `IP_ADDRESS`. The sketch URL should use the same IP and end with `/api/readings`.
4. Build with `pio run -d 06_hardware_esp32`. Upload from PlatformIO when the board is connected and open the serial monitor at 115200 baud. An accepted upload to the server returns `HTTP 202`.
5. Open the dashboard and select **ESP32 bench** in the source menu. Bench readings have a separate run record from the simulator. With synchronized UTC, the sketch sends the observation time. Until it has UTC, the API assigns the arrival time.

Start with a secured local test network and an independently measured bench target. Record the actual and displayed distances at several depths and check recovery after disconnecting Wi-Fi. The next milestone is a 48-hour logging run followed by a supervised field trial with approved placement. The proposal's hardware cost range is a planning estimate.
