import SwiftUI

struct AssistantView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    private let client = APIClient()

    @State private var messages: [AssistantMessage] = []
    @State private var input: String
    @State private var pending: AssistantPending?
    @State private var conversationId: String?
    @State private var isLoading = false
    @State private var errorMessage: String?

    private let samples: [(String, String)] = [
        ("Сколько конспектов", "Сколько всего конспектов?"),
        ("Найти про RAG", "Найди конспект про RAG"),
        ("Переименовать", "Найди конспект про RAG и переименуй его в «Гибридный поиск»"),
    ]

    init(initialInput: String = "") {
        _input = State(initialValue: initialInput)
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Шаг 3 · вопросы к своим конспектам")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.muted(scheme))
                            Text("Спросить библиотеку")
                                .font(.system(size: 20, weight: .semibold))
                                .foregroundStyle(Theme.text(scheme))
                            Text("Помощник отвечает только по вашим конспектам и показывает источники.")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.muted(scheme))
                        }

                        if messages.isEmpty && errorMessage == nil {
                            Text("Спросите о сохранённых конспектах или попросите изменить.")
                                .font(.system(size: 15))
                                .foregroundStyle(Theme.muted(scheme))
                                .padding(20)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
                        }

                        ForEach(messages) { message in
                            messageCard(message).id(message.id)
                        }

                        if let pending {
                            pendingCard(pending).id("pending")
                        }

                        if let errorMessage {
                            Text(errorMessage)
                                .font(.system(size: 14))
                                .foregroundStyle(Theme.danger(scheme))
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.raised(scheme), in: RoundedRectangle(cornerRadius: 8))
                        }
                    }
                    .padding(16)
                }
                .background(Theme.bg(scheme).ignoresSafeArea())
                .onChange(of: messages.count) { _, _ in
                    if let last = messages.last {
                        withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                composer
            }
            .navigationTitle("Тезис")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.surface(scheme), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .tint(Theme.accent(scheme))
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                }
            }
            .task {
                if ProcessInfo.processInfo.arguments.contains("--assistant-count") {
                    try? await Task.sleep(nanoseconds: 900_000_000)
                    await send("Сколько всего конспектов?")
                }
            }
        }
    }

    private func messageCard(_ message: AssistantMessage) -> some View {
        let reply = message.reply
        let isUser = message.isUser
        let statusText: String = {
            switch reply.status {
            case "confirmation_required": return "нужно подтверждение"
            case "expired": return "ошибка"
            case "cancelled": return "отменено"
            case "error": return "ошибка"
            default: return "ответ"
            }
        }()
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(isUser ? "Вы" : "Помощник")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.muted(scheme))
                Spacer()
                Text(statusText)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted(scheme))
            }
            Text(reply.answer ?? "")
                .font(.system(size: 15))
                .foregroundStyle(Theme.text(scheme))
                .fixedSize(horizontal: false, vertical: true)

            if let calls = reply.toolCalls, !calls.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(calls) { call in
                        let mark = call.ok == true ? "✓" : call.ok == false ? "✗" : "⏳"
                        Text("\(mark) \(call.name)\(call.error.map { " — \($0)" } ?? "")")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.secondary(scheme))
                    }
                }
            }

            if let sources = reply.sources, !sources.isEmpty {
                Divider().overlay(Theme.border(scheme))
                VStack(alignment: .leading, spacing: 6) {
                    Text("Источники")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted(scheme))
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(sources) { source in
                                Text(source.title)
                                    .font(.system(size: 12))
                                    .foregroundStyle(Theme.secondary(scheme))
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(Theme.raised(scheme), in: Capsule())
                                    .overlay(Capsule().stroke(Theme.border(scheme)))
                            }
                        }
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(isUser ? Theme.raised(scheme) : Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
        .padding(isUser ? .leading : .trailing, 32)
    }

    private func pendingCard(_ pending: AssistantPending) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Подтвердите изменение: \(pending.preview)")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Theme.text(scheme))
            Text("\(pending.tool) · действует \(pending.expiresInSec ?? 300) с")
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted(scheme))
            HStack(spacing: 8) {
                Button("Подтвердить") { Task { await confirm(true) } }
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.accentText(scheme))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Theme.accent(scheme), in: RoundedRectangle(cornerRadius: 8))
                Button("Отмена") { Task { await confirm(false) } }
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.text(scheme))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Theme.raised(scheme), in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.accent(scheme)))
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(Array(samples.enumerated()), id: \.offset) { _, item in
                        Button(item.0) {
                            input = item.1
                        }
                        .font(.system(size: 13))
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                }
            }
            HStack(spacing: 8) {
                TextField("Вопрос по вашей библиотеке", text: $input)
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.text(scheme))
                    .padding(10)
                    .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))
                    .onSubmit { Task { await send(input) } }
                Button {
                    Task { await send(input) }
                } label: {
                    if isLoading {
                        ProgressView().tint(Theme.accentText(scheme))
                    } else {
                        Text("Спросить")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Theme.accentText(scheme))
                    }
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 40)
                .background(Theme.accent(scheme), in: RoundedRectangle(cornerRadius: 8))
                .disabled(isLoading)
                .opacity(isLoading ? 0.5 : 1)
            }
        }
        .padding(12)
        .background(Theme.surface(scheme))
        .overlay(Rectangle().fill(Theme.border(scheme)).frame(height: 1), alignment: .top)
    }

    private func send(_ raw: String) async {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isLoading else { return }
        input = ""
        errorMessage = nil
        pending = nil
        messages.append(AssistantMessage(isUser: true, reply: AssistantReply(status: "answer", answer: text, conversationId: nil, toolCalls: nil, sources: nil, pending: nil)))
        isLoading = true
        do {
            let reply = try await client.assistantChat(message: text, conversationId: conversationId)
            apply(reply)
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    private func confirm(_ approve: Bool) async {
        guard let current = pending, !isLoading else { return }
        pending = nil
        errorMessage = nil
        isLoading = true
        do {
            let reply = try await client.assistantConfirm(pendingId: current.id, approve: approve)
            apply(reply)
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    private func apply(_ reply: AssistantReply) {
        if let conversationId = reply.conversationId { self.conversationId = conversationId }
        messages.append(AssistantMessage(isUser: false, reply: reply))
        if reply.status == "confirmation_required" { pending = reply.pending }
    }
}
