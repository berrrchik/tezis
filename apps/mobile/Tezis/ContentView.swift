import Foundation
import SwiftUI
import CryptoKit

struct ContentView: View {
    @Environment(\.colorScheme) private var scheme
    @State private var text = ""
    @State private var result: BriefResponse?
    @State private var libraryId: String?
    @State private var errorMessage: String?
    @State private var isLoading = false
    @State private var server = "проверка…"
    @State private var elapsed: Double?
    @State private var showAssistant = false
    @State private var assistantPrompt = ""
    @State private var showLibrary = false
    @State private var libraryInitialNoteId: String?
    @State private var libraryStartInMap = false
    @State private var resultScrollToken = 0

    private let client = APIClient()

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        header
                        editor
                        if let errorMessage {
                            Text(errorMessage)
                                .font(.system(size: 14))
                                .foregroundStyle(Theme.danger(scheme))
                                .padding(.vertical, 8)
                                .padding(.horizontal, 12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.raised(scheme))
                        }
                        if let result {
                            resultView(result).id("result")
                        }
                    }
                    .padding(16)
                }
                .onChange(of: resultScrollToken) { _, _ in
                    guard result != nil else { return }
                    withAnimation { proxy.scrollTo("result", anchor: .top) }
                }
            }
            .background(Theme.bg(scheme).ignoresSafeArea())
            .navigationTitle("Тезис")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.surface(scheme), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .tint(Theme.accent(scheme))
            .task {
                server = await client.health()
                let arguments = ProcessInfo.processInfo.arguments
                if arguments.contains("--library") {
                    libraryInitialNoteId = nil
                    libraryStartInMap = false
                    showLibrary = true
                } else if arguments.contains("--library-map") {
                    libraryInitialNoteId = nil
                    libraryStartInMap = true
                    showLibrary = true
                } else if arguments.contains("--assistant") {
                    assistantPrompt = ""
                    showAssistant = true
                } else if arguments.contains("--demo") {
                    text = SampleData.all[1].text
                    await submit()
                }
            }
            .sheet(isPresented: $showAssistant) { AssistantView(initialInput: assistantPrompt) }
            .sheet(isPresented: $showLibrary) {
                LibraryView(
                    initialNoteId: libraryInitialNoteId,
                    startInMap: libraryStartInMap
                ) { prompt in
                    showLibrary = false
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        assistantPrompt = prompt
                        showAssistant = true
                    }
                }
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Ваши тексты · ваш ключ · ваш сервер")
                .font(.system(size: 11, weight: .semibold))
                .textCase(.uppercase)
                .kerning(0.4)
                .foregroundStyle(Theme.accent(scheme))
            Text("Понять текст.\nСохранить главное.\nНайти связи.")
                .font(.system(size: 32, weight: .semibold))
                .lineSpacing(2)
                .foregroundStyle(Theme.text(scheme))
            Text("Вставьте статью, отчёт или транскрипт — получите резюме, три тезиса и три действия. Тезис сохранит конспект в вашу библиотеку и поможет спросить её.")
                .font(.system(size: 16))
                .foregroundStyle(Theme.secondary(scheme))
            HStack(spacing: 18) {
                Button {
                    libraryInitialNoteId = nil
                    libraryStartInMap = false
                    showLibrary = true
                } label: {
                    Text("Библиотека →")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Theme.accent(scheme))
                }
                Button {
                    assistantPrompt = ""
                    showAssistant = true
                } label: {
                    Text("Спросить библиотеку →")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Theme.accent(scheme))
                }
                Spacer()
            }
            .padding(.top, 2)
            Text("Сервер: \(server)")
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted(scheme))
        }
        .padding(.bottom, 4)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Шаг 1 · текст")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted(scheme))
                    Text("Новый конспект")
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(Theme.text(scheme))
                }
                Spacer()
                Text("\(text.trimmingCharacters(in: .whitespacesAndNewlines).count) / 6000")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
            }
            Text("Что законспектировать")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted(scheme))
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text("От 200 до 6000 символов")
                        .font(.system(size: 16))
                        .foregroundStyle(Theme.muted(scheme))
                        .padding(.top, 10)
                        .padding(.leading, 8)
                }
                TextEditor(text: $text)
                    .font(.system(size: 16))
                    .foregroundStyle(Theme.text(scheme))
                    .frame(minHeight: 200)
                    .scrollContentBackground(.hidden)
                    .padding(4)
            }
            .background(Theme.bg(scheme), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))

            VStack(alignment: .leading, spacing: 8) {
                Text("Примеры")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(SampleData.all.enumerated()), id: \.offset) { _, item in
                            Button(item.title) {
                                text = item.text
                                result = nil
                                libraryId = nil
                                errorMessage = nil
                            }
                            .font(.system(size: 14))
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                    }
                }
            }

            Button {
                Task { await submit() }
            } label: {
                HStack(spacing: 8) {
                    if isLoading {
                        ProgressView().tint(Theme.accentText(scheme))
                    }
                    Text("Собрать конспект")
                        .font(.system(size: 16, weight: .medium))
                }
                .foregroundStyle(Theme.accentText(scheme))
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(Theme.accent(scheme), in: RoundedRectangle(cornerRadius: 8))
            }
            .disabled(isLoading)
            .opacity(isLoading ? 0.5 : 1)
        }
        .padding(24)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
    }

    private func resultView(_ data: BriefResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("Результат")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
                Spacer()
                Text(data.model)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
                Text(data.cached ? "из кэша" : "новый запрос")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
                if let elapsed {
                    Text(String(format: "%.1f с", elapsed))
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.muted(scheme))
                }
            }
            Text(data.title)
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Theme.text(scheme))
            Text(data.summary)
                .font(.system(size: 16))
                .foregroundStyle(Theme.text(scheme))
            VStack(alignment: .leading, spacing: 8) {
                Text("Тезисы")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                ForEach(Array(data.bullets.enumerated()), id: \.offset) { _, line in
                    Text("• \(line)")
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.text(scheme))
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text("Действия")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                ForEach(Array(data.actions.enumerated()), id: \.offset) { index, line in
                    Text("\(index + 1). \(line)")
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.text(scheme))
                }
            }

            Divider().overlay(Theme.border(scheme))

            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(Theme.positive(scheme))
                        .frame(width: 8, height: 8)
                    Text("Сохранено в вашу библиотеку")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.positive(scheme))
                }
                HStack(spacing: 8) {
                    Button {
                        libraryInitialNoteId = libraryId
                        libraryStartInMap = true
                        showLibrary = true
                    } label: {
                        Text("Открыть на карте")
                            .font(.system(size: 13, weight: .medium))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .foregroundStyle(Theme.text(scheme))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 9)
                            .background(Theme.raised(scheme), in: RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))
                    }
                    Button {
                        assistantPrompt = libraryId.map { "Покажи конспект \($0)" } ?? "Покажи конспект «\(data.title)»"
                        showAssistant = true
                    } label: {
                        Text("Спросить библиотеку")
                            .font(.system(size: 13, weight: .medium))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .foregroundStyle(Theme.accentText(scheme))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 9)
                            .background(Theme.accent(scheme), in: RoundedRectangle(cornerRadius: 8))
                    }
                }
            }
        }
        .padding(24)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
    }

    private func briefLibraryId(for clean: String) -> String {
        let digest = SHA256.hash(data: Data(clean.utf8))
        let hex = digest.map { String(format: "%02x", $0) }.joined()
        return "br_\(hex.prefix(8))"
    }

    private func submit() async {
        errorMessage = nil
        result = nil
        libraryId = nil
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard clean.count >= 200 else {
            errorMessage = "Нужно минимум 200 символов."
            return
        }
        isLoading = true
        let started = Date()
        do {
            let data = try await client.brief(text: clean)
            libraryId = briefLibraryId(for: clean)
            result = data
            elapsed = Date().timeIntervalSince(started)
            resultScrollToken += 1
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }
}
