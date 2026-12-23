import CoreLocation
import SwiftUI

@MainActor @Observable
final class WeatherModel: NSObject, @preconcurrency CLLocationManagerDelegate {
    struct Forecast: Decodable {
        struct Current: Decodable {
            let apparent_temperature, temperature_2m: Double
            let weather_code: Int
        }
        struct Daily: Decodable {
            let temperature_2m_min, temperature_2m_max: [Double]
            let weather_code: [Int]
        }
        let current: Current
        let daily: Daily
    }
    struct Cities: Decodable {
        struct City: Decodable { let name: String; let latitude, longitude: Double }
        let results: [City]?
    }

    var forecast: Forecast?
    var place = ""
    var busy = false
    var error: String?
    var feels: Double? { forecast?.current.apparent_temperature }
    private let manager = CLLocationManager()
    private var api: API?
    private var waiting = false

    func locate(_ api: API) {
        self.api = api
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyThreeKilometers
        waiting = true
        busy = true
        error = nil
        if manager.authorizationStatus == .notDetermined { manager.requestWhenInUseAuthorization() }
        else { locationManagerDidChangeAuthorization(manager) }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard waiting else { return }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: manager.requestLocation()
        case .notDetermined: break
        default: failLocation()
        }
    }

    private func failLocation() {
        waiting = false
        busy = false
        error = "定位不可用，请手动输入城市。"
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) { failLocation() }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard waiting, let api, let coordinate = locations.last?.coordinate else { return }
        waiting = false
        Task { await query(api, city: "", position: coordinate) }
    }

    func query(_ api: API, city: String, position: CLLocationCoordinate2D? = nil) async {
        busy = true
        defer { busy = false }
        do {
            let lat: Double, lon: Double, label: String
            if let position {
                lat = position.latitude
                lon = position.longitude
                label = "当前位置"
            } else {
                let url = URL(string: "https://geocoding-api.open-meteo.com/v1/search")!
                    .appending(queryItems: [URLQueryItem(name: "name", value: city), URLQueryItem(name: "count", value: "1"),
                                            URLQueryItem(name: "language", value: "zh")])
                let bytes = try await api.data(URLRequest(url: url, timeoutInterval: 10))
                let cities = try JSONDecoder().decode(Cities.self, from: bytes)
                guard let first = cities.results?.first else { throw Problem("找不到城市，请换个名称。") }
                lat = first.latitude
                lon = first.longitude
                label = first.name
            }
            let url = URL(string: "https://api.open-meteo.com/v1/forecast?latitude=\(lat)&longitude=\(lon)&current=temperature_2m,apparent_temperature,weather_code&daily=temperature_2m_min,temperature_2m_max,weather_code&forecast_days=3&timezone=auto")!
            let bytes = try await api.data(URLRequest(url: url, timeoutInterval: 10))
            forecast = try JSONDecoder().decode(Forecast.self, from: bytes)
            place = label
            UserDefaults.standard.set(city, forKey: "weatherCity")
            error = nil
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

struct WeatherView: View {
    @Environment(Store.self) private var store
    let model: WeatherModel
    @State private var city = UserDefaults.standard.string(forKey: "weatherCity") ?? ""
    @State private var editing = false

    var body: some View {
        DisclosureGroup(isExpanded: $editing) {
            HStack {
                TextField("输入城市", text: $city)
                Button("查询") { Task { await model.query(store.api, city: city) } }.disabled(city.isEmpty)
            }
            Button("使用当前位置", systemImage: "location") { model.locate(store.api) }
            if let forecast = model.forecast {
                Text(hint(forecast.current)).font(.callout)
                let days = forecast.daily
                ForEach(0..<min(3, days.weather_code.count, days.temperature_2m_min.count, days.temperature_2m_max.count), id: \.self) { i in
                    LabeledContent(["今天", "明天", "后天"][i] + " · " + condition(days.weather_code[i]),
                                   value: "\(Int(days.temperature_2m_min[i].rounded()))° – \(Int(days.temperature_2m_max[i].rounded()))°")
                }
                Link("天气数据来自 Open-Meteo", destination: URL(string: "https://open-meteo.com/")!).font(.caption)
            }
            if let error = model.error { Text(error).foregroundStyle(.secondary) }
        } label: {
            if model.busy { ProgressView("查询天气") }
            else if let current = model.forecast?.current {
                Text("\(model.place) · \(condition(current.weather_code)) \(Int(current.temperature_2m.rounded()))° · 体感 \(Int(current.apparent_temperature.rounded()))°")
            } else { Label("按当地天气推荐", systemImage: "cloud.sun") }
        }
        .buttonStyle(.borderless).disabled(model.busy)
        .task {
            if !city.isEmpty && model.forecast == nil && !model.busy { await model.query(store.api, city: city) }
        }
    }

    private func condition(_ code: Int) -> String {
        switch code {
        case 0: return "晴"
        case 1...3: return "多云"
        case 45...48: return "雾"
        case 71...77, 85...86: return "雪"
        case 95...: return "雷雨"
        default: return "雨"
        }
    }

    private func hint(_ current: WeatherModel.Forecast.Current) -> String {
        let clothing: String
        switch current.apparent_temperature {
        case ..<0: clothing = "建议穿厚羽绒服和保暖内搭"
        case ..<8: clothing = "建议穿大衣或厚外套"
        case ..<15: clothing = "建议穿夹克或薄外套"
        case ..<22: clothing = "建议穿长袖或薄外套"
        case ..<28: clothing = "建议穿短袖或薄长袖"
        default: clothing = "建议穿透气短袖"
        }
        switch condition(current.weather_code) {
        case "雨", "雷雨": return clothing + "，出门记得带伞。"
        case "雪": return clothing + "，下雪注意防滑。"
        default: return clothing + "。"
        }
    }
}
