import SwiftUI

struct ExamplesView: View {
    @Environment(\.dismiss) private var dismiss
    private let items = ExamplesData.all

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        ForEach(items) { item in
                            card(item).id(item.id)
                        }
                    }
                    .padding(16)
                }
                .task {
                    if ProcessInfo.processInfo.arguments.contains("--autoscroll") {
                        await autoScroll(proxy)
                    }
                }
            }
            .navigationTitle("Три примера")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                }
            }
        }
    }

    private func card(_ item: LoadedExample) -> some View {
        let data = item.response
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text("Пример \(item.id + 1) · \(item.label)")
                    .font(.headline)
                Spacer()
                Text(data.model)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text("«\(String(item.input.prefix(120)))…»")
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(data.title).font(.title3.weight(.semibold))
            Text("Резюме: \(data.summary)")
            Text("Тезисы: " + data.bullets.enumerated().map { "\($0.offset + 1)) \($0.element)" }.joined(separator: " "))
                .font(.callout)
            Text("Действия: " + data.actions.enumerated().map { "\($0.offset + 1)) \($0.element)" }.joined(separator: " "))
                .font(.callout)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    private func autoScroll(_ proxy: ScrollViewProxy) async {
        guard items.count == 3 else { return }
        try? await Task.sleep(nanoseconds: 1_200_000_000)
        for index in 0..<3 {
            withAnimation(.easeInOut(duration: 0.6)) {
                proxy.scrollTo(index, anchor: .top)
            }
            try? await Task.sleep(nanoseconds: 2_800_000_000)
        }
    }
}
