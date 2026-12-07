import { Splitter } from '../../components/ui/Splitter'
import { Icon } from '../../components/ui/Icon'
import { StoreProvider } from '../../store'
import Schema from './Schema'
import QueryArea, { type QueryAreaApi } from './Query'
import logoimage from '../../assets/images/logo.png'
import './Home.css'

export default function Home() {
  let queryArea: QueryAreaApi | undefined

  return (
    <div class="home">
      <header class="home-header">
        <img src={logoimage} alt="" /> <h1>sqlitegns</h1>
        <span class="home-version">v{__APP_VERSION__}</span>
        <span class="source_link">
          <a href="./help.html" target="_blank" rel="noopener" class="home-help-link">
            ヘルプ
          </a>
          <a href="https://github.com/gearsns/sqlitegns" aria-label="GitHub">
            <Icon name="github" size={24} />
          </a>
        </span>
      </header>
      <div class="home-content">
        <StoreProvider>
          <Splitter
            position="vertical"
            initialSize="255px"
            primary={
              <div class="placeholder _1">
                <Schema addEdit={tableName => queryArea?.addEdit(tableName)} addQuery={(sql, title) => queryArea?.addQuery(sql, title)} insertText={text => queryArea?.insertText(text)} openMemo={() => queryArea?.openMemo()} />
              </div>
            }
            secondary={
              <div class="placeholder _2">
                <QueryArea ref={api => (queryArea = api)} />
              </div>
            }
          />
        </StoreProvider>
      </div>
    </div>
  )
}
