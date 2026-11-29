import {
  AlarmClock, Archive, Armchair, Baby, Banknote, BicepsFlexed, Bike,
  Bird, BookOpen, Bookmark, Brain, BriefcaseBusiness, Building2, BusFront,
  Calculator, Calendar, CalendarDays, Camera, CarFront, Cat, ChartNoAxesCombined,
  Check, Circle, CircleDollarSign, Clapperboard, ClipboardCheck, ClipboardList, Clock, Cloud,
  CodeXml, Coffee, Coins, Compass, Container, CookingPot, Cpu,
  CreditCard, Database, Dog, Drill, Dumbbell, Factory, FileText,
  Film, Flag, Flame, FlaskConical, Flower2, Folder, FolderKanban, Footprints,
  Fuel, Gamepad2, Gift, GitBranch, Globe, GraduationCap, Hammer,
  Handshake, HardDrive, HardHat, Headphones, Heart, HeartHandshake, HeartPulse,
  Hospital, House, KeyRound, Landmark, Languages, Laptop, Leaf,
  LibraryBig, Lightbulb, Luggage, Mail, Map, MapPin, Medal,
  MessageCircle, MessagesSquare, Mic, Monitor, Mountain, Music2, Network,
  NotebookPen, PaintRoller, Paintbrush, Palette, Paperclip, PartyPopper, PawPrint,
  PenTool, PencilRuler, PiggyBank, Pill, Pin, Plane, Presentation,
  ReceiptText, Router, Server, ShieldCheck, Ship, ShoppingCart, Smartphone,
  Sofa, Sparkles, Square, Star, Stethoscope, Sun, Tag,
  Target, Tent, Terminal, Ticket, Timer, TrainFront, TreePine,
  TrendingUp, Trophy, Users, UsersRound, Utensils, Wallet, Warehouse,
  WashingMachine, Wifi, Wrench,
} from 'lucide-vue-next'
import type { Component } from 'vue'
import NarcoticsAnonymousIcon from './NarcoticsAnonymousIcon.vue'

const groups = {
  'Работа и проекты': 'BriefcaseBusiness:работа,Building2:офис,Presentation:презентация,ChartNoAxesCombined:отчёт,ClipboardList:план,FolderKanban:проект,Handshake:договор,Factory:производство,UsersRound:команда',
  'IT и серверы': 'Server:сервер,Database:база данных,HardDrive:диск,Cloud:облако,ShieldCheck:безопасность,Network:сеть,Router:маршрутизатор,Wifi:беспроводная связь,Terminal:терминал,CodeXml:код,GitBranch:ветка,Container:контейнер,Globe:сайт,Monitor:монитор,Laptop:ноутбук,Cpu:процессор,Smartphone:телефон',
  'Дом и семья': 'House:дом,KeyRound:ключи,HeartHandshake:семья,Baby:дети,Armchair:мебель,Utensils:еда,CookingPot:готовка,WashingMachine:стирка,Sofa:диван,ShoppingCart:покупки,Gift:подарок',
  'Финансы и платежи': 'Wallet:кошелёк,Banknote:деньги,Landmark:банк,CreditCard:карта,ReceiptText:платёж,CircleDollarSign:накопления,PiggyBank:копилка,Coins:монеты,Calculator:расчёт,TrendingUp:инвестиции',
  'Автомобиль и путешествия': 'CarFront:автомобиль,Warehouse:гараж,Fuel:топливо,BusFront:автобус,TrainFront:поезд,Plane:самолёт,MapPin:адрес,Map:карта,Compass:компас,Luggage:багаж,Tent:палатка,Ship:корабль',
  'Спорт и здоровье': 'Dumbbell:зал,Timer:бег,Bike:велосипед,BicepsFlexed:силовые,Medal:спорт,Trophy:победа,HeartPulse:здоровье,Stethoscope:медицина,Pill:лекарство,Hospital:больница,Footprints:ходьба',
  'Образование и чтение': 'GraduationCap:образование,BookOpen:книга,LibraryBig:библиотека,Languages:языки,NotebookPen:конспект,Lightbulb:идея,Brain:саморазвитие,FlaskConical:наука,PencilRuler:учёба',
  'Творчество и медиа': 'Palette:творчество,Paintbrush:рисование,PenTool:дизайн,Music2:музыка,Headphones:наушники,Camera:фотография,Film:кино,Mic:микрофон,Clapperboard:видео',
  'Общение и мероприятия': 'MessageCircle:общение,MessagesSquare:переписка,Mail:почта,Users:сообщество,Heart:благотворительность,CalendarDays:мероприятия,PartyPopper:праздник,Flame:духовность,Sparkles:вдохновение',
  'Документы и ремонт': 'FileText:документ,Paperclip:вложение,Folder:папка,Archive:архив,ClipboardCheck:чеклист,Hammer:строительство,Drill:сверление,Wrench:ремонт,PaintRoller:покраска,HardHat:каска',
  'Природа и отдых': 'TreePine:природа,Leaf:растение,Flower2:цветок,Mountain:горы,PawPrint:животные,Dog:собака,Cat:кошка,Bird:птица,Gamepad2:игры,Sun:отдых,Coffee:кофе,Ticket:билет',
  'Время и символы': 'Clock:время,Calendar:календарь,AlarmClock:будильник,Flag:флаг,Star:звезда,Bookmark:закладка,Tag:метка,Circle:круг,Square:квадрат,Pin:булавка,Check:галочка,Target:цель,NarcoticsAnonymous:Анонимные Наркоманы',
}

const components: Record<string, Component> = {
  AlarmClock, Archive, Armchair, Baby, Banknote, BicepsFlexed, Bike,
  Bird, BookOpen, Bookmark, Brain, BriefcaseBusiness, Building2, BusFront,
  Calculator, Calendar, CalendarDays, Camera, CarFront, Cat, ChartNoAxesCombined,
  Check, Circle, CircleDollarSign, Clapperboard, ClipboardCheck, ClipboardList, Clock, Cloud,
  CodeXml, Coffee, Coins, Compass, Container, CookingPot, Cpu,
  CreditCard, Database, Dog, Drill, Dumbbell, Factory, FileText,
  Film, Flag, Flame, FlaskConical, Flower2, Folder, FolderKanban, Footprints,
  Fuel, Gamepad2, Gift, GitBranch, Globe, GraduationCap, Hammer,
  Handshake, HardDrive, HardHat, Headphones, Heart, HeartHandshake, HeartPulse,
  Hospital, House, KeyRound, Landmark, Languages, Laptop, Leaf,
  LibraryBig, Lightbulb, Luggage, Mail, Map, MapPin, Medal,
  MessageCircle, MessagesSquare, Mic, Monitor, Mountain, Music2, Network,
  NotebookPen, PaintRoller, Paintbrush, Palette, Paperclip, PartyPopper, PawPrint,
  PenTool, PencilRuler, PiggyBank, Pill, Pin, Plane, Presentation,
  ReceiptText, Router, Server, ShieldCheck, Ship, ShoppingCart, Smartphone,
  Sofa, Sparkles, Square, Star, Stethoscope, Sun, Tag,
  Target, Tent, Terminal, Ticket, Timer, TrainFront, TreePine,
  TrendingUp, Trophy, Users, UsersRound, Utensils, Wallet, Warehouse,
  WashingMachine, Wifi, Wrench, NarcoticsAnonymous: NarcoticsAnonymousIcon,
}
export const iconGroups = Object.entries(groups).map(([name, icons]) => ({
  name,
  icons: icons.split(',').map(entry => {
    const [key, label] = entry.split(':')
    return { key, label }
  }).filter(item => item.key in components),
}))

export function folderIcon(key?: string) {
  return components[key ?? ''] || Folder
}
