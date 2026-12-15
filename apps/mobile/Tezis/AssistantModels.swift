import SwiftUI

struct AssistantToolCall: Decodable, Identifiable {
    var id: String { "\(name)-\(preview ?? "")-\(error ?? "")-\(ok.map(String.init) ?? "")" }
    let name: String
    let ok: Bool?
    let error: String?
    let preview: String?
}

struct AssistantSource: Decodable, Identifiable {
    var id: String { briefId }
    let briefId: String
    let title: String

    enum CodingKeys: String, CodingKey {
        case briefId = "id"
        case title
    }
}

struct AssistantPending: Decodable {
    let id: String
    let tool: String
    let preview: String
    let expiresInSec: Int?

    enum CodingKeys: String, CodingKey {
        case id, tool, preview
        case expiresInSec = "expires_in_sec"
    }
}

struct AssistantReply: Decodable {
    let status: String
    let answer: String?
    let conversationId: String?
    let toolCalls: [AssistantToolCall]?
    let sources: [AssistantSource]?
    let pending: AssistantPending?

    enum CodingKeys: String, CodingKey {
        case status, answer, pending, sources
        case conversationId = "conversation_id"
        case toolCalls = "tool_calls"
    }
}

struct AssistantMessage: Identifiable {
    let id = UUID()
    let isUser: Bool
    let reply: AssistantReply
}

struct AssistantChatRequest: Encodable {
    let message: String
    let conversationId: String?

    enum CodingKeys: String, CodingKey {
        case message
        case conversationId = "conversation_id"
    }
}

struct AssistantConfirmRequest: Encodable {
    let pendingId: String
    let approve: Bool

    enum CodingKeys: String, CodingKey {
        case approve
        case pendingId = "pending_id"
    }
}

extension APIClient {
    private func assistantPost(_ path: String, body: some Encodable) async throws -> AssistantReply {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if let reply = try? JSONDecoder().decode(AssistantReply.self, from: data) {
            if status == 200 { return reply }
            throw APIError.message(reply.answer ?? "Ошибка помощника.")
        }
        throw APIError.badStatus(status)
    }

    func assistantChat(message: String, conversationId: String?) async throws -> AssistantReply {
        try await assistantPost("api/assistant/chat", body: AssistantChatRequest(message: message, conversationId: conversationId))
    }

    func assistantConfirm(pendingId: String, approve: Bool) async throws -> AssistantReply {
        try await assistantPost("api/assistant/confirm", body: AssistantConfirmRequest(pendingId: pendingId, approve: approve))
    }
}
