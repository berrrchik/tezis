import Foundation
import SwiftUI

struct LibraryView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    private let client = APIClient()
    private let initialNoteId: String?
    private let onAsk: (String) -> Void

    private enum Phase { case loading, ready, empty, error }
    private enum ViewMode: String, CaseIterable { case list = "Список", map = "Карта" }
    private struct RelatedItem { let edge: LibraryMapEdge; let other: LibraryMapNode }

    @State private var phase: Phase = .loading
    @State private var map: LibraryMapResponse?
    @State private var errorMessage = ""
    @State private var mode: ViewMode
    @State private var query = ""
    @State private var selectedId: String?
    @State private var selectedCluster: Int?
    @State private var pathStartId: String?
    @State private var pathTargetId: String?
    @State private var pathLoading = false
    @State private var pathData: LibraryPathResponse?
    @State private var pathError: String?

    init(initialNoteId: String? = nil, startInMap: Bool = false, onAsk: @escaping (String) -> Void) {
        self.initialNoteId = initialNoteId
        self.onAsk = onAsk
        _mode = State(initialValue: startInMap ? .map : .list)
    }

    var body: some View {
        NavigationStack {
            content
                .background(Theme.bg(scheme).ignoresSafeArea())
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
                    if map == nil { await load() }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .loading:
            VStack(spacing: 10) {
                ProgressView().tint(Theme.accent(scheme))
                Text("Собираю библиотеку…")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.muted(scheme))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .error:
            VStack(alignment: .leading, spacing: 12) {
                Text("Не удалось загрузить библиотеку: \(errorMessage)")
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.danger(scheme))
                Button("Повторить") { Task { await load() } }
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.accentText(scheme))
                    .padding(.horizontal, 16)
                    .padding(.vertical, 9)
                    .background(Theme.accent(scheme), in: RoundedRectangle(cornerRadius: 8))
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        case .empty:
            Text("Библиотека пуста — сделайте первый конспект, и он появится здесь.")
                .font(.system(size: 15))
                .foregroundStyle(Theme.muted(scheme))
                .padding(20)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        case .ready:
            if let map {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        header(map)
                        viewTabs
                        searchField
                        if mode == .list {
                            listContent(map)
                        } else {
                            mapContent(map)
                        }
                    }
                    .padding(16)
                }
            }
        }
    }

    private func header(_ map: LibraryMapResponse) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Шаг 2 · ваша библиотека")
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted(scheme))
            Text("Библиотека")
                .font(.system(size: 24, weight: .semibold))
                .foregroundStyle(Theme.text(scheme))
            HStack(spacing: 6) {
                Circle().fill(Theme.positive(scheme)).frame(width: 8, height: 8)
                Text(countLine(map.stats))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.positive(scheme))
                Spacer()
                Button("Обновить") { Task { await load() } }
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.accent(scheme))
                    .buttonStyle(.plain)
            }
            Text("Конспекты сохраняются в вашей библиотеке и на карте связей.")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted(scheme))
        }
    }

    private var viewTabs: some View {
        HStack(spacing: 0) {
            ForEach(ViewMode.allCases, id: \.self) { item in
                let active = item == mode
                Button {
                    mode = item
                    resetPath()
                } label: {
                    Text(item.rawValue)
                        .font(.system(size: 13, weight: active ? .medium : .regular))
                        .foregroundStyle(active ? Theme.text(scheme) : Theme.secondary(scheme))
                        .padding(.horizontal, 18)
                        .frame(height: 34)
                        .background(active ? Theme.surface(scheme) : Color.clear, in: RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(Theme.bg(scheme), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 14))
                .foregroundStyle(Theme.muted(scheme))
            TextField("Поиск по библиотеке", text: $query)
                .font(.system(size: 15))
                .foregroundStyle(Theme.text(scheme))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Theme.muted(scheme))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 40)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))
        .onChange(of: query) { _, _ in resetPath() }
    }

    @ViewBuilder
    private func listContent(_ map: LibraryMapResponse) -> some View {
        let tokens = queryTokens(query)
        let nodes = sortedNodes(map)
        let shown = tokens.isEmpty ? nodes : nodes.filter { matches($0, tokens: tokens) }
        VStack(alignment: .leading, spacing: 10) {
            if shown.isEmpty {
                Text("По запросу «\(query.trimmingCharacters(in: .whitespacesAndNewlines))» ничего не нашлось. Попробуйте другой запрос или очистите поиск.")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.muted(scheme))
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
            } else {
                LazyVStack(spacing: 8) {
                    ForEach(shown) { node in
                        listRow(node, map: map)
                    }
                }
            }
            Text(listStatus(total: nodes.count, shown: shown.count))
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted(scheme))
        }
    }

    private func listRow(_ node: LibraryMapNode, map: LibraryMapResponse) -> some View {
        let meta = [dateLabel(node.updatedAt.isEmpty ? node.createdAt : node.updatedAt), clusterLabel(node.cluster, map)]
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
        let selected = node.id == selectedId
        return Button {
            selectedId = node.id
            resetPath()
            mode = .map
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(meta)
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.muted(scheme))
                Text(node.title)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Text(node.summary.isEmpty ? "Резюме не сохранено." : node.summary)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.secondary(scheme))
                    .multilineTextAlignment(.leading)
                    .lineLimit(2)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .stroke(selected ? Theme.accent(scheme) : Theme.border(scheme), lineWidth: selected ? 1.5 : 1)
            )
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func mapContent(_ map: LibraryMapResponse) -> some View {
        if !map.insights.isEmpty {
            insightsRow(map)
        }
        clustersRow(map)
        pathSection(map)
        mapGraph(map)
        selectedPanel(map)
    }

    private func insightsRow(_ map: LibraryMapResponse) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(map.insights.enumerated()), id: \.offset) { _, insight in
                    Button {
                        applyInsight(insight, map: map)
                    } label: {
                        HStack(alignment: .top, spacing: 8) {
                            Circle()
                                .fill(insight.kind == "pair" ? Theme.positive(scheme) : Theme.accent(scheme))
                                .frame(width: 7, height: 7)
                                .padding(.top, 5)
                            Text(insight.text)
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.secondary(scheme))
                                .multilineTextAlignment(.leading)
                                .lineLimit(3)
                        }
                        .padding(10)
                        .frame(width: 244, alignment: .leading)
                        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border(scheme)))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func clustersRow(_ map: LibraryMapResponse) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                clusterChip(label: "Все темы", color: nil, active: selectedCluster == nil) {
                    selectedCluster = nil
                    resetPath()
                }
                ForEach(map.clusters) { cluster in
                    clusterChip(
                        label: "\(cluster.label) · \(cluster.size)",
                        color: Theme.cluster(cluster.id, scheme),
                        active: selectedCluster == cluster.id
                    ) {
                        selectedCluster = selectedCluster == cluster.id ? nil : cluster.id
                        resetPath()
                    }
                }
            }
        }
    }

    private func clusterChip(label: String, color: Color?, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let color {
                    Circle().fill(color).frame(width: 8, height: 8)
                }
                Text(label)
                    .font(.system(size: 12))
                    .foregroundStyle(active ? Theme.text(scheme) : Theme.secondary(scheme))
            }
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(active ? Theme.raised(scheme) : Theme.bg(scheme), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(active ? Theme.accent(scheme) : Theme.border(scheme)))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func pathSection(_ map: LibraryMapResponse) -> some View {
        if let path = pathData, let pathNodes = path.nodes {
            VStack(alignment: .leading, spacing: 8) {
                Text("Путь между конспектами · \(path.steps ?? max(0, pathNodes.count - 1)) \(plural(path.steps ?? max(0, pathNodes.count - 1), "шаг", "шага", "шагов"))")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(pathNodes.enumerated()), id: \.offset) { index, id in
                            Button {
                                selectedId = id
                                resetPath()
                            } label: {
                                Text(nodeTitle(id, map: map))
                                    .font(.system(size: 12))
                                    .foregroundStyle(Theme.text(scheme))
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 5)
                                    .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 6))
                                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border(scheme)))
                            }
                            .buttonStyle(.plain)
                            if index < pathNodes.count - 1 {
                                Text("→")
                                    .font(.system(size: 12))
                                    .foregroundStyle(Theme.muted(scheme))
                            }
                        }
                    }
                }
                let sharedParts = (path.edges ?? []).map { edge -> String in
                    if edge.shared.isEmpty { return "\(Int((edge.similarity * 100).rounded()))% близости" }
                    return edge.shared.prefix(2).joined(separator: ", ")
                }
                if !sharedParts.isEmpty {
                    Text("общие темы на шагах: \(sharedParts.joined(separator: " · "))")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted(scheme))
                }
                HStack {
                    Spacer()
                    Button("Сбросить путь") { resetPath() }
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.accent(scheme))
                        .buttonStyle(.plain)
                }
            }
            .padding(12)
            .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.accent(scheme)))
        } else if let start = pathStartId {
            HStack(alignment: .center, spacing: 8) {
                if pathLoading {
                    ProgressView().tint(Theme.accent(scheme))
                }
                Text(pathError ?? "Путь: от «\(nodeTitle(start, map: map))» выберите второй конспект на карте")
                    .font(.system(size: 12))
                    .foregroundStyle(pathError == nil ? Theme.secondary(scheme) : Theme.danger(scheme))
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                if pathError != nil, let target = pathTargetId {
                    Button("Повторить") { loadPath(from: start, to: target) }
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.accent(scheme))
                        .buttonStyle(.plain)
                }
                Button("Отменить") { resetPath() }
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.accent(scheme))
                    .buttonStyle(.plain)
            }
            .padding(12)
            .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.accent(scheme)))
        }
    }

    private func mapGraph(_ map: LibraryMapResponse) -> some View {
        let tokens = queryTokens(query)
        let matchIds: Set<String>? = tokens.isEmpty ? nil : Set(map.nodes.filter { matches($0, tokens: tokens) }.map { $0.id })
        let byId = Dictionary(uniqueKeysWithValues: map.nodes.map { ($0.id, $0) })
        let pathNodeIds = Set(pathData?.nodes ?? [])
        let pathEdgeKeys = Set((pathData?.edges ?? []).map { edgeKey($0.from, $0.to) })
        return GeometryReader { geo in
            let size = geo.size
            ZStack {
                Canvas { context, canvasSize in
                    for edge in map.edges {
                        guard let a = byId[edge.from], let b = byId[edge.to] else { continue }
                        let key = edgeKey(edge.from, edge.to)
                        let isPath = pathEdgeKeys.contains(key)
                        let incident = selectedId == edge.from || selectedId == edge.to
                        let bothMatch = matchIds.map { $0.contains(edge.from) && $0.contains(edge.to) } ?? false
                        let sameSelectedCluster = selectedCluster != nil
                            && byId[edge.from]?.cluster == selectedCluster
                            && byId[edge.to]?.cluster == selectedCluster
                        let dimmed = (selectedCluster != nil && byId[edge.from]?.cluster != selectedCluster && byId[edge.to]?.cluster != selectedCluster)
                            || (matchIds != nil && !(matchIds?.contains(edge.from) ?? false) && !(matchIds?.contains(edge.to) ?? false))
                            || (!pathNodeIds.isEmpty && !isPath)

                        var color = Theme.border(scheme)
                        var lineWidth = 0.8 + edge.similarity * 1.8
                        var dash: [CGFloat] = edge.sameCluster ? [] : [4, 4]
                        var opacity = 0.85
                        if isPath {
                            color = Theme.accent(scheme)
                            lineWidth = 2.8
                            dash = []
                            opacity = 1
                        } else if pathNodeIds.isEmpty && incident {
                            color = Theme.accent(scheme)
                            lineWidth = 2.2
                            opacity = 0.9
                        } else if pathNodeIds.isEmpty && bothMatch {
                            color = Theme.accent(scheme)
                            lineWidth = 1.8
                            opacity = 0.65
                        } else if pathNodeIds.isEmpty && sameSelectedCluster {
                            color = Theme.accent(scheme)
                            opacity = 0.7
                        } else if dimmed {
                            opacity = 0.12
                        }

                        var path = Path()
                        path.move(to: point(a, size: canvasSize))
                        path.addLine(to: point(b, size: canvasSize))
                        context.opacity = opacity
                        context.stroke(
                            path,
                            with: .color(color),
                            style: StrokeStyle(lineWidth: lineWidth, dash: dash)
                        )
                    }
                }
                ForEach(map.nodes) { node in
                    let isSelected = node.id == selectedId
                    let isMatch = matchIds?.contains(node.id) ?? false
                    let inPath = pathNodeIds.contains(node.id)
                    let color = Theme.cluster(node.cluster, scheme)
                    let dimmed = (selectedCluster != nil && node.cluster != selectedCluster)
                        || (matchIds != nil && !isMatch)
                        || (!pathNodeIds.isEmpty && !inPath)
                    Button {
                        handleNodeTap(node.id)
                    } label: {
                        ZStack {
                            if isSelected || isMatch || inPath {
                                Circle()
                                    .fill(Theme.accent(scheme).opacity(isSelected ? 0.18 : 0.10))
                                    .frame(width: 36, height: 36)
                            }
                            Circle()
                                .fill(isSelected || inPath ? color : Theme.surface(scheme))
                                .frame(width: 20, height: 20)
                                .overlay(Circle().stroke(color, lineWidth: 2))
                            if isMatch && !isSelected {
                                Circle()
                                    .stroke(Theme.accent(scheme), lineWidth: 2)
                                    .frame(width: 28, height: 28)
                            }
                        }
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .position(point(node, size: size))
                    .opacity(dimmed ? 0.25 : 1)
                    .accessibilityLabel("\(node.title) — тема \(clusterLabel(node.cluster, map))")
                }
            }
            .frame(width: size.width, height: size.height)
        }
        .frame(height: 360)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(alignment: .bottom) {
            Text("Карта связей: нажмите на узел, чтобы открыть конспект")
                .font(.system(size: 11))
                .foregroundStyle(Theme.muted(scheme))
                .padding(.bottom, 8)
                .allowsHitTesting(false)
        }
    }

    @ViewBuilder
    private func selectedPanel(_ map: LibraryMapResponse) -> some View {
        if let node = selectedNode(map) {
            let cluster = clusterLabel(node.cluster, map)
            let allRelated = relatedItems(node, map: map)
            let shownRelated = Array(allRelated.prefix(3))
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Circle().fill(Theme.cluster(node.cluster, scheme)).frame(width: 8, height: 8)
                    Text("Тема: \(cluster)")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted(scheme))
                }
                Text(node.title)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                    .fixedSize(horizontal: false, vertical: true)
                Text(node.summary.isEmpty ? "Резюме не сохранено." : node.summary)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.secondary(scheme))
                    .fixedSize(horizontal: false, vertical: true)
                Text("Ключевые слова")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted(scheme))
                if node.keywords.isEmpty {
                    Text("пока нет")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted(scheme))
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(node.keywords, id: \.self) { keyword in
                                Text(keyword)
                                    .font(.system(size: 12))
                                    .foregroundStyle(Theme.secondary(scheme))
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(Theme.surface(scheme), in: Capsule())
                                    .overlay(Capsule().stroke(Theme.border(scheme)))
                            }
                        }
                    }
                }
                Text("Связанные конспекты")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted(scheme))
                if shownRelated.isEmpty {
                    Text("Связанных конспектов пока нет.")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted(scheme))
                } else {
                    VStack(spacing: 6) {
                        ForEach(Array(shownRelated.enumerated()), id: \.offset) { _, item in
                            relatedRow(item)
                        }
                    }
                    if allRelated.count > shownRelated.count {
                        Text("и ещё \(allRelated.count - shownRelated.count) \(plural(allRelated.count - shownRelated.count, "связанный конспект", "связанных конспекта", "связанных конспектов"))")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.muted(scheme))
                    }
                }
                HStack(spacing: 8) {
                    Button {
                        togglePath(node.id)
                    } label: {
                        Text(pathStartId != nil ? "Отменить путь" : "Путь отсюда")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Theme.text(scheme))
                            .padding(.horizontal, 12)
                            .frame(minHeight: 38)
                            .background(Theme.raised(scheme), in: RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))
                    }
                    .buttonStyle(.plain)
                    Button {
                        askAbout(node)
                    } label: {
                        Text("Спросить библиотеку")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Theme.accentText(scheme))
                            .padding(.horizontal, 12)
                            .frame(minHeight: 38)
                            .background(Theme.accent(scheme), in: RoundedRectangle(cornerRadius: 8))
                    }
                    .buttonStyle(.plain)
                }
                .padding(.top, 2)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
        }
    }

    private func relatedRow(_ item: RelatedItem) -> some View {
        Button {
            resetPath()
            selectedId = item.other.id
        } label: {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.other.title)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.text(scheme))
                        .multilineTextAlignment(.leading)
                    if !item.edge.shared.isEmpty {
                        Text("общие темы: \(item.edge.shared.prefix(3).joined(separator: ", "))")
                            .font(.system(size: 11))
                            .foregroundStyle(Theme.muted(scheme))
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 4)
                Text("\(Int((item.edge.similarity * 100).rounded()))%")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted(scheme))
                    .monospacedDigit()
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.bg(scheme), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))
        }
        .buttonStyle(.plain)
    }

    @MainActor
    private func load() async {
        phase = .loading
        errorMessage = ""
        do {
            let data = try await client.libraryMap()
            map = data
            if data.nodes.isEmpty {
                selectedId = nil
                phase = .empty
                return
            }
            phase = .ready
            if let initialNoteId, data.nodes.contains(where: { $0.id == initialNoteId }) {
                selectedId = initialNoteId
            } else if selectedId == nil || !data.nodes.contains(where: { $0.id == selectedId }) {
                selectedId = data.nodes.first?.id
            }
        } catch {
            errorMessage = errorMessage(for: error)
            phase = .error
        }
    }

    private func errorMessage(for error: Error) -> String {
        if error is URLError {
            return "сервис недоступен или нет соединения."
        }
        return error.localizedDescription
    }

    private func handleNodeTap(_ id: String) {
        guard let map else { return }
        if pathLoading { return }
        if let start = pathStartId {
            if pathData != nil {
                resetPath()
                selectedId = id
                return
            }
            if id == start { return }
            selectedId = id
            pathTargetId = id
            loadPath(from: start, to: id)
            return
        }
        selectedId = id
        if !map.nodes.contains(where: { $0.id == id }) { return }
    }

    private func togglePath(_ id: String) {
        if pathStartId != nil {
            resetPath()
            return
        }
        pathStartId = id
        pathTargetId = nil
        pathData = nil
        pathError = nil
        pathLoading = false
        selectedId = id
    }

    private func loadPath(from: String, to: String) {
        pathLoading = true
        pathData = nil
        pathError = nil
        Task {
            do {
                let result = try await client.libraryPath(from: from, to: to)
                await MainActor.run {
                    pathLoading = false
                    if result.found == true, let nodes = result.nodes, let edges = result.edges {
                        pathData = LibraryPathResponse(
                            ok: result.ok,
                            found: true,
                            nodes: nodes,
                            edges: edges,
                            steps: result.steps ?? edges.count,
                            message: result.message,
                            error: result.error
                        )
                    } else {
                        pathError = result.message ?? result.error ?? "Общих тем не нашлось — попробуйте другую пару."
                    }
                }
            } catch {
                await MainActor.run {
                    pathLoading = false
                    pathError = errorMessage(for: error)
                }
            }
        }
    }

    private func resetPath() {
        pathStartId = nil
        pathTargetId = nil
        pathData = nil
        pathError = nil
        pathLoading = false
    }

    private func applyInsight(_ insight: LibraryInsight, map: LibraryMapResponse) {
        guard let first = insight.nodeIds.first(where: { id in map.nodes.contains(where: { $0.id == id }) }) else { return }
        selectedCluster = nil
        query = ""
        resetPath()
        selectedId = first
    }

    private func askAbout(_ node: LibraryMapNode) {
        dismiss()
        onAsk("Покажи конспект \(node.id)")
    }

    private func selectedNode(_ map: LibraryMapResponse) -> LibraryMapNode? {
        if let selectedId, let found = map.nodes.first(where: { $0.id == selectedId }) {
            return found
        }
        return map.nodes.first
    }

    private func relatedItems(_ node: LibraryMapNode, map: LibraryMapResponse) -> [RelatedItem] {
        let byId = Dictionary(uniqueKeysWithValues: map.nodes.map { ($0.id, $0) })
        return map.edges.compactMap { edge -> RelatedItem? in
            guard edge.from == node.id || edge.to == node.id else { return nil }
            let otherId = edge.from == node.id ? edge.to : edge.from
            guard let other = byId[otherId] else { return nil }
            return RelatedItem(edge: edge, other: other)
        }
        .sorted { $0.edge.similarity > $1.edge.similarity }
    }

    private func nodeTitle(_ id: String, map: LibraryMapResponse) -> String {
        map.nodes.first(where: { $0.id == id })?.title ?? id
    }

    private func clusterLabel(_ id: Int, _ map: LibraryMapResponse) -> String {
        map.clusters.first(where: { $0.id == id })?.label ?? "тема \(id + 1)"
    }

    private func point(_ node: LibraryMapNode, size: CGSize) -> CGPoint {
        CGPoint(
            x: (0.07 + node.x * 0.86) * size.width,
            y: (0.07 + node.y * 0.86) * size.height
        )
    }

    private func edgeKey(_ a: String, _ b: String) -> String {
        [a, b].sorted().joined(separator: "|")
    }

    private func sortedNodes(_ map: LibraryMapResponse) -> [LibraryMapNode] {
        map.nodes.sorted { a, b in
            let da = parseDate(a.updatedAt.isEmpty ? a.createdAt : a.updatedAt) ?? .distantPast
            let db = parseDate(b.updatedAt.isEmpty ? b.createdAt : b.updatedAt) ?? .distantPast
            if da != db { return da > db }
            return a.title.localizedCompare(b.title) == .orderedAscending
        }
    }

    private func normalized(_ text: String) -> String {
        text.lowercased().replacingOccurrences(of: "ё", with: "е")
    }

    private func queryTokens(_ text: String) -> [String] {
        normalized(text)
            .split(whereSeparator: { $0 == " " || $0 == "\n" || $0 == "\t" })
            .map(String.init)
    }

    private func matches(_ node: LibraryMapNode, tokens: [String]) -> Bool {
        guard !tokens.isEmpty else { return true }
        let haystack = normalized(([node.title, node.summary] + node.keywords).joined(separator: " "))
        return tokens.allSatisfy { haystack.contains($0) }
    }

    private func countLine(_ stats: LibraryMapStats) -> String {
        "\(countLabel(stats.briefs, "конспект", "конспекта", "конспектов")) · \(countLabel(stats.clusters, "тема", "темы", "тем")) · \(countLabel(stats.edges, "связь", "связи", "связей"))"
    }

    private func listStatus(total: Int, shown: Int) -> String {
        let clean = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty {
            return "Всего \(countLabel(total, "конспект", "конспекта", "конспектов"))"
        }
        if shown == 0 {
            return "Поиск «\(clean)»: ничего не найдено"
        }
        return "Поиск «\(clean)»: найдено \(countLabel(shown, "конспект", "конспекта", "конспектов"))"
    }

    private func countLabel(_ count: Int, _ one: String, _ few: String, _ many: String) -> String {
        "\(count) \(plural(count, one, few, many))"
    }

    private func plural(_ count: Int, _ one: String, _ few: String, _ many: String) -> String {
        let mod10 = count % 10
        let mod100 = count % 100
        if mod10 == 1 && mod100 != 11 { return one }
        if mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) { return few }
        return many
    }

    private func parseDate(_ iso: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFraction.date(from: iso) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: iso)
    }

    private func dateLabel(_ iso: String) -> String {
        guard let date = parseDate(iso) else { return "" }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "сегодня" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "ru_RU")
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: Date())
        formatter.dateFormat = sameYear ? "d MMMM" : "d MMMM yyyy"
        return formatter.string(from: date)
    }
}
