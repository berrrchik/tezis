import Foundation
import SwiftUI

struct LibraryMapStats: Decodable {
    let briefs: Int
    let edges: Int
    let clusters: Int
    let isolated: Int
    let embeddingsReady: Bool?
    let embeddingsVectors: Int?
    let embeddingsTotal: Int?

    enum CodingKeys: String, CodingKey {
        case briefs, edges, clusters, isolated
        case embeddingsReady = "embeddings_ready"
        case embeddingsVectors = "embeddings_vectors"
        case embeddingsTotal = "embeddings_total"
    }
}

struct LibraryMapNode: Decodable, Identifiable {
    let id: String
    let title: String
    let summary: String
    let createdAt: String
    let updatedAt: String
    let cluster: Int
    let x: Double
    let y: Double
    let degree: Int
    let keywords: [String]

    enum CodingKeys: String, CodingKey {
        case id, title, summary, cluster, x, y, degree, keywords
        case createdAt = "created_at"
        case updatedAt = "updated_at"
    }
}

struct LibraryMapEdge: Decodable {
    let from: String
    let to: String
    let similarity: Double
    let shared: [String]
    let sameCluster: Bool

    enum CodingKeys: String, CodingKey {
        case from, to, similarity, shared
        case sameCluster = "same_cluster"
    }
}

struct LibraryCluster: Decodable, Identifiable {
    let id: Int
    let label: String
    let size: Int
    let keywords: [String]
}

struct LibraryInsight: Decodable {
    let kind: String
    let text: String
    let nodeIds: [String]

    enum CodingKeys: String, CodingKey {
        case kind, text
        case nodeIds = "node_ids"
    }
}

struct LibraryMapResponse: Decodable {
    let ok: Bool?
    let method: String
    let stats: LibraryMapStats
    let nodes: [LibraryMapNode]
    let edges: [LibraryMapEdge]
    let clusters: [LibraryCluster]
    let insights: [LibraryInsight]
}

struct LibraryPathEdge: Decodable {
    let from: String
    let to: String
    let similarity: Double
    let shared: [String]
}

struct LibraryPathResponse: Decodable {
    let ok: Bool?
    let found: Bool?
    let nodes: [String]?
    let edges: [LibraryPathEdge]?
    let steps: Int?
    let message: String?
    let error: String?
}

private struct LibraryErrorBody: Decodable {
    let error: String?
    let message: String?
}

extension APIClient {
    func libraryMap() async throws -> LibraryMapResponse {
        let url = baseURL.appendingPathComponent("api/library/map")
        let (data, response) = try await session.data(from: url)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            if let body = try? JSONDecoder().decode(LibraryErrorBody.self, from: data),
               let message = body.error ?? body.message {
                throw APIError.message(message)
            }
            throw APIError.badStatus(status)
        }
        return try JSONDecoder().decode(LibraryMapResponse.self, from: data)
    }

    func libraryPath(from: String, to: String) async throws -> LibraryPathResponse {
        var components = URLComponents(
            url: baseURL.appendingPathComponent("api/library/map/path"),
            resolvingAgainstBaseURL: false
        )
        components?.queryItems = [
            URLQueryItem(name: "from", value: from),
            URLQueryItem(name: "to", value: to),
        ]
        guard let url = components?.url else { throw APIError.badStatus(0) }
        let (data, response) = try await session.data(from: url)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            if let body = try? JSONDecoder().decode(LibraryErrorBody.self, from: data),
               let message = body.error ?? body.message {
                throw APIError.message(message)
            }
            throw APIError.badStatus(status)
        }
        return try JSONDecoder().decode(LibraryPathResponse.self, from: data)
    }
}

extension Theme {
    static func cluster(_ id: Int, _ scheme: ColorScheme) -> Color {
        let palette = scheme == .dark
            ? ["c9aef2", "9fd6ae", "e7c98c", "8ecbe5"]
            : ["5b3f8a", "2f6b3f", "8a6a1f", "2b627c"]
        let index = ((id % palette.count) + palette.count) % palette.count
        return Color(hex: palette[index])
    }
}
