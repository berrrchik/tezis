import Foundation

enum APIError: LocalizedError {
    case message(String)
    case badStatus(Int)

    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        case .badStatus(let code): return "Сервер вернул \(code)."
        }
    }
}

struct APIClient {
    let baseURL: URL
    private let session: URLSession

    init(baseURL: URL? = nil) {
        let configured = Bundle.main.object(forInfoDictionaryKey: "APIBaseURL") as? String
        self.baseURL = baseURL ?? URL(string: configured ?? "http://127.0.0.1:8080")!
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 90
        self.session = URLSession(configuration: config)
    }

    func brief(text: String) async throws -> BriefResponse {
        var request = URLRequest(url: baseURL.appendingPathComponent("api/brief"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(BriefRequest(text: text))

        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            if let failure = try? JSONDecoder().decode(ErrorResponse.self, from: data) {
                throw APIError.message(failure.error)
            }
            throw APIError.badStatus(status)
        }
        return try JSONDecoder().decode(BriefResponse.self, from: data)
    }

    func health() async -> String {
        do {
            let (data, _) = try await session.data(
                from: baseURL.appendingPathComponent("api/health"))
            let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            if object?["mock"] as? Bool == true { return "mock-режим" }
            return object?["model"] as? String ?? "сервер отвечает"
        } catch {
            return "сервер недоступен"
        }
    }
}
